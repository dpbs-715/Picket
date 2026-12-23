//! Select from redacted text, never from a preview. Both streams are independent.
use serde::Deserialize;
use std::fmt::Write;

const PREVIEW_CHARS: usize = 6_000;
const PAGE_CHARS: usize = 24_000;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Query {
    stream: Option<Stream>,
    head: Option<usize>,
    tail: Option<usize>,
    offset: Option<usize>,
    limit: Option<usize>,
    char_offset: Option<usize>,
    search: Option<String>,
    context: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Stream {
    Stdout,
    Stderr,
    Both,
}

pub(super) struct View {
    pub text: String,
    pub lines: usize,
    pub truncated: bool,
}

impl View {
    pub fn omitted(text: &str) -> Self {
        Self {
            text: String::new(),
            lines: text.lines().count(),
            truncated: !text.is_empty(),
        }
    }
}

fn prefix(text: &str, chars: usize) -> &str {
    text.char_indices()
        .nth(chars)
        .map_or(text, |(end, _)| &text[..end])
}

fn suffix(text: &str, chars: usize) -> &str {
    if chars == 0 {
        return "";
    }
    text.char_indices()
        .rev()
        .nth(chars - 1)
        .map_or(text, |(start, _)| &text[start..])
}

impl Query {
    pub fn includes(&self, stream: &str) -> bool {
        match self.stream {
            Some(Stream::Stdout) => stream == "stdout",
            Some(Stream::Stderr) => stream == "stderr",
            _ => true,
        }
    }

    pub fn select(&self, text: &str, preview: bool) -> View {
        let lines = text.lines().count();
        let start = self.offset.unwrap_or(1).saturating_sub(1);
        if let Some(needle) = self.search.as_deref().filter(|s| !s.is_empty()) {
            return self.matches(text, lines, start, needle);
        }
        let explicit = self.head.is_some() || self.tail.is_some();
        if explicit
            || (preview
                && self.offset.is_none()
                && self.limit.is_none()
                && self.char_offset.is_none())
        {
            let head = self.head.unwrap_or(if explicit { 0 } else { lines });
            let tail = self.tail.unwrap_or(if explicit { 0 } else { lines });
            let budget = if explicit { PAGE_CHARS } else { PREVIEW_CHARS };
            if head.saturating_add(tail) >= lines && text.chars().count() <= budget {
                return View {
                    text: text.into(),
                    lines,
                    truncated: false,
                };
            }
            let first = if head >= lines {
                text.len()
            } else {
                text.split_inclusive('\n').take(head).map(str::len).sum()
            };
            let last = if tail >= lines {
                text.len()
            } else {
                text.split_inclusive('\n')
                    .rev()
                    .take(tail)
                    .map(str::len)
                    .sum()
            };
            let left = match (head, tail) {
                (0, _) => 0,
                (_, 0) => budget,
                _ => budget / 3,
            };
            let a = prefix(&text[..first], left);
            let b = suffix(&text[text.len() - last..], budget - a.chars().count());
            let omitted = text.len() - a.len() - b.len();
            return View {
                text: format!("{a}\n… [{omitted} bytes omitted; {lines} lines total] …\n{b}"),
                lines,
                truncated: true,
            };
        }
        let mut iter = text.split_inclusive('\n');
        let from = iter.by_ref().take(start).map(str::len).sum::<usize>();
        let len = self.limit.map_or(text.len() - from, |limit| {
            iter.take(limit).map(str::len).sum()
        });
        let block = &text[from..from + len];
        let skip = prefix(block, self.char_offset.unwrap_or(0)).len();
        let page = prefix(&block[skip..], PAGE_CHARS);
        View {
            text: page.into(),
            lines,
            truncated: page.len() != text.len(),
        }
    }

    // Merge overlapping context windows without building a line index proportional
    // to the number of matches. Line numbers are one-based in the retained stream.
    fn matches(&self, text: &str, lines: usize, start: usize, needle: &str) -> View {
        let mut hits = text
            .lines()
            .enumerate()
            .skip(start)
            .filter_map(|(i, line)| line.contains(needle).then_some(i))
            .peekable();
        let mut result = String::new();
        let mut remaining = PAGE_CHARS;
        let mut count = 0;
        let mut clipped = false;
        let context = self.context.unwrap_or(0);
        let mut until = 0;
        for (i, line) in text.lines().enumerate() {
            if hits.peek() == Some(&i) {
                until = i.saturating_add(context).saturating_add(1);
                hits.next();
            }
            if i >= until {
                let Some(next) = hits.peek() else {
                    break;
                };
                if next.saturating_sub(i) > context {
                    continue;
                }
            }
            if remaining < 32 || count >= self.limit.unwrap_or(usize::MAX) {
                return View {
                    text: result,
                    lines,
                    truncated: true,
                };
            }
            // Keep the hit in view even in a minified document. Oversized context
            // lines should not consume the entire page before its first match.
            let hit = line.find(needle);
            let width = if hit.is_some() {
                remaining - 24
            } else {
                (remaining - 24).min(500)
            };
            let start_byte = hit.map_or(0, |at| {
                let before = width.saturating_sub(needle.chars().count()) / 2;
                at - suffix(&line[..at], before).len()
            });
            let shown = prefix(&line[start_byte..], width);
            let left = if start_byte > 0 { "…" } else { "" };
            let right = if start_byte + shown.len() < line.len() {
                "…"
            } else {
                ""
            };
            let _ = writeln!(result, "{}: {left}{shown}{right}", i + 1);
            clipped |= shown.len() < line.len();
            remaining -= shown.chars().count() + 24;
            count += 1;
        }
        View {
            text: result,
            lines,
            truncated: clipped,
        }
    }
}
