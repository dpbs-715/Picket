//! A transfer conflict lives in memory, not in the original checkout or Git index.
//! The model supplies only the replacement blocks. Rust keeps all clean lines verbatim.
use super::transfer::conflict;
use crate::repository::remote::line_has_conflict_markers;
use std::ops::Range;

pub(crate) struct TransferConflict {
    pub path: String,
    pub base: String,
    pub upstream: String,
    pub local: String,
    pub conflicted: String,
    blocks: Vec<Block>,
}

struct Block {
    range: Range<usize>,
    line: usize,
    target: Range<usize>,
    base: Range<usize>,
    selected: Range<usize>,
}

impl TransferConflict {
    pub(super) fn parse(
        path: &str,
        base: Vec<u8>,
        upstream: Vec<u8>,
        local: Vec<u8>,
        merged: Vec<u8>,
    ) -> Result<Self, String> {
        let text = |bytes| String::from_utf8(bytes).map_err(|_| conflict(path));
        let base = text(base)?;
        let upstream = text(upstream)?;
        let local = text(local)?;
        if [&base, &upstream, &local]
            .iter()
            .any(|s| line_has_conflict_markers(s))
        {
            return Err(conflict(path));
        }
        let conflicted = text(merged)?;
        let markers = [
            "<<<<<<< target",
            "||||||| base",
            "=======",
            ">>>>>>> selected",
        ];
        let mut blocks = Vec::new();
        let mut positions = [0..0, 0..0, 0..0, 0..0];
        let (mut offset, mut start_line, mut next) = (0, 0, 0);
        for (number, line) in conflicted.split_inclusive('\n').enumerate() {
            if line_has_conflict_markers(line) {
                if line.trim_end_matches(['\r', '\n']) != markers[next] {
                    return Err(conflict(path));
                }
                if next == 0 {
                    start_line = number + 1;
                }
                positions[next] = offset..offset + line.len();
                next += 1;
                if next == markers.len() {
                    let [first, base, divider, last] = &positions;
                    blocks.push(Block {
                        range: first.start..last.end,
                        line: start_line,
                        target: first.end..base.start,
                        base: base.end..divider.start,
                        selected: divider.end..last.start,
                    });
                    next = 0;
                }
            }
            offset += line.len();
        }
        if next != 0 || blocks.is_empty() {
            return Err(conflict(path));
        }
        Ok(Self {
            path: path.into(),
            base,
            upstream,
            local,
            conflicted,
            blocks,
        })
    }

    pub(crate) fn lines(&self) -> Vec<usize> {
        self.blocks.iter().map(|block| block.line).collect()
    }

    // Preserve the existing direct ordering shortcuts for one unambiguous insertion pair.
    pub(crate) fn insertion(&self) -> Option<(usize, &str, &str)> {
        let [block] = self.blocks.as_slice() else {
            return None;
        };
        if !block.base.is_empty()
            || [&self.base, &self.upstream, &self.local]
                .iter()
                .any(|s| !s.ends_with('\n'))
        {
            return None;
        }
        let target = &self.conflicted[block.target.clone()];
        let selected = &self.conflicted[block.selected.clone()];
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
        Some((block.line, target, selected))
    }

    pub(super) fn combine(&self, blocks: &[&str]) -> Result<Vec<u8>, String> {
        if blocks.len() != self.blocks.len() {
            return Err(format!(
                "Expected {} replacement block(s) for `{}` in file order.",
                self.blocks.len(),
                self.path
            ));
        }
        let mut output = String::new();
        let mut offset = 0;
        for (original, block) in self.blocks.iter().zip(blocks) {
            let range = &original.range;
            if !block.is_empty() && range.end < self.conflicted.len() && !block.ends_with('\n') {
                return Err(
                    "End the replacement with a newline to preserve the next unchanged line."
                        .into(),
                );
            }
            output.push_str(&self.conflicted[offset..range.start]);
            output.push_str(block);
            offset = range.end;
        }
        output.push_str(&self.conflicted[offset..]);
        if output.contains('\0') || line_has_conflict_markers(&output) || output.trim().is_empty() {
            return Err(format!(
                "Invalid or unresolved text in `{}`. Review the conflict blocks.",
                self.path
            ));
        }
        Ok(output.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacements_are_bound_to_complete_blocks_and_preserve_every_other_byte() {
        let block = "<<<<<<< target\r\nnew\r\n||||||| base\r\nold\r\n=======\r\nmine\r\n>>>>>>> selected\r\n";
        let text = format!("first\r\n{block}unchanged\r\n{block}last");
        let parse = |text: &str| {
            TransferConflict::parse(
                "example",
                b"old\r\n".to_vec(),
                b"new\r\n".to_vec(),
                b"mine\r\n".to_vec(),
                text.as_bytes().to_vec(),
            )
        };
        assert!(parse("git failed").is_err());
        assert!(parse(&text.replace("||||||| base", "invalid")).is_err());
        let conflict = parse(&text).unwrap();
        assert_eq!(conflict.lines(), [2, 10]);
        assert!(conflict.insertion().is_none());
        assert!(conflict.combine(&["one\n"]).is_err());
        assert!(conflict.combine(&["one", "two\n"]).is_err());
        assert!(conflict.combine(&["one\n", "=======\n"]).is_err());
        assert_eq!(
            conflict.combine(&["one\r\n", ""]).unwrap(),
            b"first\r\none\r\nunchanged\r\nlast"
        );
    }
}
