//! Prepare a batch of non-overlapping exact replacements against one file revision.

use super::{MAX_EDIT_TEXT_BYTES, MAX_PREVIEW_CHARS, format_edit_preview};
use serde::Deserialize;
use serde_json::Value;
use std::{borrow::Cow, ops::Range};

const MAX_EDITS: usize = 16;
const MAX_LOCATIONS: usize = 5;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TextEdit {
    old_text: String,
    new_text: String,
}

pub(super) fn parse_edits(args: &Value) -> Result<Vec<TextEdit>, String> {
    let edits = if let Some(edits) = args.get("edits") {
        if args.get("oldText").is_some() || args.get("newText").is_some() {
            return Err(
                "Send either `edits` or a single `oldText`/`newText` pair, not both.".into(),
            );
        }
        if !edits
            .as_array()
            .is_some_and(|items| (1..=MAX_EDITS).contains(&items.len()))
        {
            return Err(format!(
                "`edits` must contain 1 to {MAX_EDITS} replacements."
            ));
        }
        serde_json::from_value(edits.clone()).map_err(|err| format!("Invalid edit batch: {err}"))?
    } else {
        vec![TextEdit {
            old_text: args
                .get("oldText")
                .and_then(Value::as_str)
                .ok_or("Missing required `oldText` string for `edit_repo_file`.")?
                .into(),
            new_text: args
                .get("newText")
                .and_then(Value::as_str)
                .ok_or("Missing required `newText` string for `edit_repo_file`.")?
                .into(),
        }]
    };
    if edits.iter().any(|edit| {
        edit.old_text.is_empty() || edit.old_text.contains('\0') || edit.new_text.contains('\0')
    }) {
        return Err("Each `oldText` must be a non-empty exact snippet; replacement strings cannot contain NUL bytes.".into());
    }
    let old_len: usize = edits.iter().map(|edit| edit.old_text.len()).sum();
    let new_len: usize = edits.iter().map(|edit| edit.new_text.len()).sum();
    if old_len > MAX_EDIT_TEXT_BYTES || new_len > MAX_EDIT_TEXT_BYTES {
        return Err("Replacement text exceeds the 256 KB batch limit.".into());
    }
    Ok(edits)
}

pub(super) struct PreparedEdits {
    pub(super) content: String,
    pub(super) preview: String,
}

struct LocatedEdit<'a> {
    range: Range<usize>,
    old: Cow<'a, str>,
    replacement: Cow<'a, str>,
}

fn file_uses_crlf(text: &str) -> bool {
    text.contains("\r\n")
        && text.bytes().enumerate().all(|(offset, byte)| {
            byte != b'\n' || offset > 0 && text.as_bytes()[offset - 1] == b'\r'
        })
}

fn line_endings(text: &str, crlf: bool) -> Cow<'_, str> {
    // Line-oriented reads use LF in their numbered output. Keep CRLF in the file
    // rather than forcing models to guess its on-disk line endings.
    if crlf && text.contains('\n') && !file_uses_crlf(text) {
        Cow::Owned(text.replace("\r\n", "\n").replace('\n', "\r\n"))
    } else {
        Cow::Borrowed(text)
    }
}

fn match_locations(original: &str, text: &str) -> Vec<usize> {
    let mut locations = Vec::new();
    let mut offset = 0;
    while let Some(found) = original[offset..].find(text) {
        let position = offset + found;
        locations.push(position);
        if locations.len() >= MAX_LOCATIONS {
            break;
        }
        // Step one character, not the entire match, so an overlapping occurrence
        // still makes the target ambiguous.
        offset = position
            + text
                .chars()
                .next()
                .expect("validated needle is non-empty")
                .len_utf8();
    }
    locations
}

pub(super) fn prepare_edits(
    original: &str,
    path: &str,
    edits: &[TextEdit],
) -> Result<PreparedEdits, String> {
    let mut located = Vec::with_capacity(edits.len());
    let crlf = file_uses_crlf(original);
    for (index, edit) in edits.iter().enumerate() {
        let old = line_endings(&edit.old_text, crlf);
        let replacement = line_endings(&edit.new_text, crlf);
        let number = index + 1;
        if old == replacement {
            return Err(format!(
                "Edit {number}: `newText` is identical to `oldText`; no edit needed."
            ));
        }
        let locations = match_locations(original, &old);
        let [start] = locations.as_slice() else {
            if locations.is_empty() {
                return Err(format!(
                    "Edit {number}: exact `oldText` was not found in `{path}`. Read the file and supply exact matching lines."
                ));
            }
            let lines = locations
                .iter()
                .map(|offset| {
                    (1 + original.as_bytes()[..*offset]
                        .iter()
                        .filter(|byte| **byte == b'\n')
                        .count())
                    .to_string()
                })
                .collect::<Vec<_>>()
                .join(", ");
            let count = if locations.len() == MAX_LOCATIONS {
                format!("at least {MAX_LOCATIONS}")
            } else {
                locations.len().to_string()
            };
            return Err(format!(
                "Edit {number}: `oldText` matched {count} locations in `{path}` (lines {lines}). Include enough surrounding context to select one occurrence."
            ));
        };
        located.push(LocatedEdit {
            range: *start..*start + old.len(),
            old,
            replacement,
        });
    }
    located.sort_unstable_by_key(|edit| edit.range.start);
    if located
        .windows(2)
        .any(|pair| pair[0].range.end > pair[1].range.start)
    {
        return Err(format!(
            "Replacements overlap in `{path}`. Combine them into one exact replacement or use disjoint snippets."
        ));
    }
    let mut content = String::new();
    let mut cursor = 0;
    let mut preview = String::new();
    for edit in located {
        content.push_str(&original[cursor..edit.range.start]);
        content.push_str(&edit.replacement);
        cursor = edit.range.end;
        if preview.chars().count() <= MAX_PREVIEW_CHARS {
            if !preview.is_empty() {
                preview.push('\n');
            }
            preview.push_str(&format_edit_preview(
                path,
                original,
                &edit.old,
                &edit.replacement,
            ));
        }
    }
    content.push_str(&original[cursor..]);
    if preview.chars().count() > MAX_PREVIEW_CHARS {
        preview =
            preview.chars().take(MAX_PREVIEW_CHARS).collect::<String>() + "\n… (preview truncated)";
    }
    Ok(PreparedEdits { content, preview })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn edits_are_matched_against_one_snapshot_and_keep_windows_line_endings() {
        let original = "old name\r\nsecond line\r\nleave me\r\noriginal end\r\n";
        let edits = parse_edits(&json!({"edits":[
            {"oldText":"original end", "newText":"new end"},
            {"oldText":"old name\nsecond line", "newText":"new name\nsecond line"},
        ]}))
        .unwrap();
        let prepared = prepare_edits(original, "project.txt", &edits).unwrap();
        assert_eq!(
            prepared.content,
            "new name\r\nsecond line\r\nleave me\r\nnew end\r\n"
        );
        assert!(prepared.preview.contains("L1-L2"));
        assert!(prepared.preview.contains("L4-L4"));
    }

    #[test]
    fn rejects_overlap_and_ambiguous_targets_instead_of_guessing() {
        let overlapping = parse_edits(&json!({"edits":[
            {"oldText":"abcdef", "newText":"a"}, {"oldText":"defghi", "newText":"b"},
        ]}))
        .unwrap();
        assert!(
            prepare_edits("abcdefghi", "file.txt", &overlapping)
                .err()
                .unwrap()
                .contains("overlap")
        );
        let ambiguous = parse_edits(&json!({"oldText":"aa", "newText":"new"})).unwrap();
        assert!(
            prepare_edits("aaa", "file.txt", &ambiguous)
                .err()
                .unwrap()
                .contains("matched 2 locations")
        );
    }
}
