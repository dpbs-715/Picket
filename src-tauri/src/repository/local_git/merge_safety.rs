use super::Operation;
use crate::{
    i18n::repository::local_git::{Text, ignored_overlap, message},
    repository::{Result, commit, parse, runner::GitReader},
};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub(super) async fn ignored_paths(reader: &GitReader, root: &Path) -> Result<Vec<u8>> {
    reader
        .bytes(
            root,
            &[
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
                "--no-empty-directory",
                "-z",
            ],
        )
        .await
}

impl Operation<'_> {
    pub(super) async fn protect_ignored_files(
        &self,
        writer: &GitReader,
        source: &str,
        fast_forward: bool,
    ) -> Result<Vec<u8>> {
        let ignored = ignored_paths(&self.reader, &self.root).await?;
        if ignored.is_empty() {
            return Ok(ignored);
        }
        let locale = self.locale();
        let preview;
        let result = if fast_forward {
            source
        } else {
            // ort can overwrite ignored files during a divergent merge despite
            // --no-overwrite-ignore. Ask the same strategy for its result tree without
            // touching the checkout or index, including any synthetic conflict paths.
            let merged = writer
                .write(&self.root, &["merge-tree", "--write-tree", "HEAD", source])
                .await?;
            if !matches!(merged.code, Some(0 | 1)) {
                return Err(message(locale, Text::GitFailed).into());
            }
            let first_line = merged
                .bytes
                .split(|byte| *byte == b'\n')
                .next()
                .unwrap_or_default();
            preview = parse::utf8_with_locale(first_line, locale)?;
            if !matches!(preview.len(), 40 | 64)
                || !preview.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(message(locale, Text::GitFailed).into());
            }
            preview.as_str()
        };
        let changes = self
            .reader
            .bytes(
                &self.root,
                &[
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "--no-ext-diff",
                    "--no-textconv",
                    "-z",
                    self.head()?,
                    result,
                    "--",
                ],
            )
            .await?;
        let tracked = commit::stage_entries_by_path(&self.before.index)?;
        for entry in changes
            .split(|byte| *byte == 0)
            .filter(|entry| !entry.is_empty())
        {
            let path = parse::utf8_with_locale(entry, locale)?;
            parse::relative(&path)?;
            let path = Path::new(&path);
            let mut prefix = PathBuf::new();
            for component in path.components() {
                prefix.push(component);
                let on_disk = self.root.join(&prefix);
                match fs::symlink_metadata(&on_disk) {
                    Ok(meta) if prefix != path && meta.is_dir() => continue,
                    Ok(_)
                        if !tracked.contains_key(
                            prefix.to_str().ok_or("Git returned an invalid path")?,
                        ) =>
                    {
                        return Err(ignored_overlap(locale, &prefix.display().to_string()));
                    }
                    // Do not traverse through a tracked symlink or file on the way to a new path.
                    Ok(_) => break,
                    Err(error) if error.kind() == ErrorKind::NotFound => break,
                    Err(_) => return Err(ignored_overlap(locale, &prefix.display().to_string())),
                }
            }
        }
        Ok(ignored)
    }
}
