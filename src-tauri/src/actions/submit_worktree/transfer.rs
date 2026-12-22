//! Replay the authorized payload onto a different base without ever editing the source checkout.
use super::{create::TransferPayload, inspect::run_git_bytes};
use crate::{actions::session_store::SubmitPathPreflightSnapshot, repository::types::Change};
use std::{collections::HashMap, fs, os::unix::fs::PermissionsExt, path::Path};

pub(crate) struct Insertion {
    pub path: String,
    pub line: usize,
    pub target_lines: usize,
    pub selected_lines: usize,
}

pub(crate) enum InsertionOrder {
    TargetFirst,
    SelectedFirst,
}

struct BaseChange {
    old: String,
    new: String,
    mode: String,
}

pub(super) struct TransferBase(HashMap<String, BaseChange>);

impl TransferBase {
    pub async fn inspect(
        root: &Path,
        head: &str,
        base: &str,
        selected: &[Change],
    ) -> Result<Self, String> {
        let mut changed = HashMap::new();
        if head == base || selected.is_empty() {
            return Ok(Self(changed));
        }
        // One literal, NUL-delimited lookup for the batch. Renames have two independent
        // paths and we must not silently delete a changed source or replace a new destination.
        let mut args = vec![
            "diff-tree",
            "--no-commit-id",
            "--no-renames",
            "--no-abbrev",
            "--raw",
            "-r",
            "-z",
            head,
            base,
            "--",
        ];
        for file in selected {
            args.push(&file.path);
            args.extend(file.previous_path.as_deref());
        }
        let (ok, out, err) = run_git_bytes(root, &args, false, true).await?;
        if !ok {
            return Err(format!("Cannot compare the submission base: {err}"));
        }
        let mut fields = out.split(|b| *b == 0);
        while let Some(header) = fields.next().filter(|h| !h.is_empty()) {
            let path = fields
                .next()
                .and_then(|b| std::str::from_utf8(b).ok())
                .ok_or("Invalid base path")?;
            let header = std::str::from_utf8(header).map_err(|_| "Invalid base record")?;
            let fields: Vec<_> = header
                .trim_start_matches(':')
                .split_ascii_whitespace()
                .collect();
            let [old_mode, new_mode, old, new, "M"] = fields.as_slice() else {
                return Err(conflict(path));
            };
            if old_mode != new_mode || !matches!(*old_mode, "100644" | "100755") {
                return Err(conflict(path));
            }
            changed.insert(
                path.to_owned(),
                BaseChange {
                    old: old.to_string(),
                    new: new.to_string(),
                    mode: old_mode.to_string(),
                },
            );
        }
        Ok(Self(changed))
    }

    /// Returns whether we waited for a human decision and must recheck the full transfer.
    pub async fn replay<F: Future<Output = Option<InsertionOrder>>>(
        &self,
        root: &Path,
        snap: &mut SubmitPathPreflightSnapshot,
        payload: &mut TransferPayload,
        decide: &impl Fn(Insertion) -> F,
    ) -> Result<bool, String> {
        let path = &snap.path;
        if let Some(prev) = &snap.previous_path
            && self.0.contains_key(prev)
        {
            return Err(conflict(prev));
        }
        let Some(delta) = self.0.get(path) else {
            return Ok(false);
        };
        let TransferPayload::File { mode, bytes } = payload else {
            return Err(conflict(path));
        };
        if snap.previous_path.is_some()
            || snap.head_oid.as_ref() != Some(&delta.old)
            || !matches!(snap.range_kind.as_str(), "unstaged" | "partial" | "staged")
            || (*mode & 0o111 != 0) != (delta.mode == "100755")
        {
            return Err(conflict(path));
        }
        let old = read_blob(root, &delta.old).await?;
        let new = read_blob(root, &delta.new).await?;
        if old.contains(&0) || new.contains(&0) || bytes.contains(&0) {
            return Err(conflict(path));
        }
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
        for (name, data) in [("base", &old), ("target", &new), ("selected", &*bytes)] {
            fs::write(dir.path().join(name), data).map_err(|e| e.to_string())?;
        }
        // No merge drivers or index writes. Never copy conflict markers into the worktree.
        let (ok, merged, _) = run_git_bytes(
            dir.path(),
            &["merge-file", "--diff3", "-p", "target", "base", "selected"],
            false,
            true,
        )
        .await?;
        drop(dir);
        *bytes = if ok {
            merged
        } else {
            let parts = InsertionParts::parse(&merged, [&old, &new, bytes])
                .ok_or_else(|| conflict(path))?;
            let order = decide(parts.question(path)).await.ok_or_else(|| {
                format!("Insertion order not approved for `{path}`. Keep both versions and stop. Do not retry or ask again.")
            })?;
            parts.combine(order)
        };
        // Cleanup compares the live draft with worktree_state and the pushed blob with
        // submitted_state. They intentionally differ when the selected delta was replayed.
        snap.submitted_state = payload.to_state();
        Ok(!ok)
    }
}

// Allow only a single collision between complete line insertions at an empty base
// range. Existing markers, overlapping text, replacements and multiple conflicts stop.
struct InsertionParts<'a> {
    before: &'a str,
    target: &'a str,
    selected: &'a str,
    after: &'a str,
}

impl<'a> InsertionParts<'a> {
    fn parse(output: &'a [u8], inputs: [&[u8]; 3]) -> Option<Self> {
        let output = std::str::from_utf8(output).ok()?;
        let markers = [
            "<<<<<<< target\n",
            "||||||| base\n",
            "=======\n",
            ">>>>>>> selected\n",
        ];
        for input in inputs {
            let text = std::str::from_utf8(input).ok()?;
            if !text.ends_with('\n') || markers.iter().any(|marker| text.contains(marker)) {
                return None;
            }
        }
        if markers
            .iter()
            .any(|marker| output.matches(marker).count() != 1)
        {
            return None;
        }
        let (before, rest) = output.split_once(markers[0])?;
        let (target, rest) = rest.split_once(markers[1])?;
        let (selected, after) = rest.strip_prefix(markers[2])?.split_once(markers[3])?;
        let remote_lines: std::collections::HashSet<_> = target.lines().map(str::trim).collect();
        if target.trim().is_empty()
            || selected.trim().is_empty()
            || selected
                .lines()
                .map(str::trim)
                .any(|line| !line.is_empty() && remote_lines.contains(line))
        {
            return None;
        }
        Some(Self {
            before,
            target,
            selected,
            after,
        })
    }

    fn question(&self, path: &str) -> Insertion {
        Insertion {
            path: path.into(),
            line: self.before.lines().count() + 1,
            target_lines: self.target.lines().count(),
            selected_lines: self.selected.lines().count(),
        }
    }

    fn combine(self, order: InsertionOrder) -> Vec<u8> {
        let (first, last) = match order {
            InsertionOrder::TargetFirst => (self.target, self.selected),
            InsertionOrder::SelectedFirst => (self.selected, self.target),
        };
        [self.before, first, last, self.after].concat().into_bytes()
    }
}

async fn read_blob(root: &Path, oid: &str) -> Result<Vec<u8>, String> {
    let (ok, bytes, err) = run_git_bytes(root, &["cat-file", "blob", oid], false, true).await?;
    if !ok {
        return Err(format!("Cannot read submission base: {err}"));
    }
    Ok(bytes)
}

fn conflict(path: &str) -> String {
    format!(
        "Cannot safely replay `{path}` onto the selected base. Inspect the differences read-only and propose a resolution. Preserve the draft; do not retry unchanged or bypass the conflict."
    )
}
