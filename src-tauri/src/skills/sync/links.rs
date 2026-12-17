//! Resolve hot-synced Markdown while the private clone exists. Runtime reads stay skill-local.

use super::validation::{SkillFiles, is_valid_skill_name};
use crate::skills::{MAX_SKILL_FILE_BYTES, MAX_SKILL_FILES_PER_SKILL};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    path::{Component, Path},
};

#[cfg(test)]
mod tests;

const ROOT: &str = "{{REPO_ROOT}}/";
const RULE_DESTINATION: &str = "references/picket-rules";

fn resolve_relative(source: &str, target: &str) -> Result<String, String> {
    let mut stack: Vec<_> = source.split('/').collect();
    stack.pop();
    for comp in Path::new(target).components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if stack.pop().is_none() {
                    return Err(format!("Relative link escapes skill directory: `{target}`"));
                }
            }
            Component::Normal(seg) => stack.push(seg.to_str().ok_or("Invalid document name")?),
            Component::RootDir | Component::Prefix(_) => {
                return Err("Relative link cannot be absolute.".into());
            }
        }
    }
    Ok(stack.join("/"))
}

fn has_url_scheme(target: &str) -> bool {
    let Some((scheme, _)) = target.split_once(':') else {
        return false;
    };
    !scheme.is_empty()
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn checked_repository_doc(path: &str) -> Result<(), String> {
    if !path.ends_with(".md")
        || path.split('/').any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || part == "evals"
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
    {
        return Err(format!("Invalid shared Markdown document path: `{path}`"));
    }
    Ok(())
}

fn read_rule(root: &Path, path: &str) -> Result<String, String> {
    let mut file = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        file.push(part);
        let meta = fs::symlink_metadata(&file)
            .map_err(|err| format!("Cannot inspect shared rule `{path}`: {err}"))?;
        if parts.peek().is_some() {
            if !meta.is_dir() {
                return Err(format!("Invalid shared rule directory in `{path}`"));
            }
        } else if !meta.is_file() || meta.len() > MAX_SKILL_FILE_BYTES {
            return Err(format!(
                "Shared rule `{path}` must be a regular file within the size limit."
            ));
        }
    }
    fs::read_to_string(file).map_err(|err| format!("Cannot read shared rule `{path}`: {err}"))
}

struct RuleImports<'a> {
    skill: &'a str,
    pending: BTreeSet<String>,
}

impl RuleImports<'_> {
    fn repository_link(&mut self, path: &str) -> Result<String, String> {
        checked_repository_doc(path)?;
        if let Some(rule) = path.strip_prefix("rules/") {
            self.pending.insert(rule.to_owned());
            if self.pending.len() > MAX_SKILL_FILES_PER_SKILL {
                return Err("Too many shared rule references.".into());
            }
            return Ok(format!("skill://{}/{RULE_DESTINATION}/{rule}", self.skill));
        }
        // Resolve both source and rendered skill entries through the active registry. Never
        // import another skill's files or consult a host's generated directory.
        if let Some((name, doc)) = path.strip_prefix("skills/").and_then(|p| p.split_once('/'))
            && is_valid_skill_name(name)
        {
            return Ok(format!("{ROOT}skills/{name}/{doc}"));
        }
        if let Some(name) = path
            .strip_prefix("generated/")
            .and_then(|p| p.strip_suffix("/SKILL.md"))
            && is_valid_skill_name(name)
        {
            return Ok(format!("{ROOT}skills/{name}/SKILL.md"));
        }
        Err(format!("Unsupported repository document: `{path}`"))
    }

    fn rewrite(
        &mut self,
        source: &str,
        markdown: &str,
        local_files: Option<&HashSet<String>>,
    ) -> Result<Vec<u8>, String> {
        let mut output = String::new();
        let mut copied = 0;
        let mut consumed = 0;
        for (index, ch) in markdown.char_indices() {
            if index < consumed {
                continue;
            }
            let rest = &markdown[index..];
            let (start, target) = if ch == ']' && rest.starts_with("](") {
                let raw = &rest[2..];
                let Some(end) = raw.find([')', '\n']) else {
                    continue;
                };
                if raw.as_bytes()[end] != b')' {
                    continue;
                }
                consumed = index + 3 + end;
                let trimmed = raw[..end].trim_start().trim_start_matches('<');
                let target = trimmed
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_end_matches('>');
                (index + 2 + end - trimmed.len(), target)
            } else if ch == '{' && rest.starts_with("{{REPO_ROOT}}/rules/") {
                // Directory skills also use literal paths, e.g. `{{REPO_ROOT}}/rules/...md`.
                let end = rest
                    .find(|c: char| c.is_whitespace() || "`\"'<>)]".contains(c))
                    .unwrap_or(rest.len());
                consumed = index + end;
                (index, rest[..end].trim_end_matches([',', '.', ';', ':']))
            } else {
                continue;
            };
            let target = target.split('#').next().unwrap_or("");
            if target.is_empty() || has_url_scheme(target) {
                continue;
            }
            let link = if let Some(path) = target.strip_prefix(ROOT) {
                self.repository_link(path)?
            } else {
                let resolved = resolve_relative(source, target)?;
                if let Some(files) = local_files {
                    if !files.contains(&resolved) {
                        return Err(format!(
                            "Broken relative link: `{target}` (resolved `{resolved}` not found)."
                        ));
                    }
                    continue;
                }
                self.repository_link(&resolved)?
            };
            output.push_str(&markdown[copied..start]);
            output.push_str(&link);
            copied = start + target.len();
        }
        output.push_str(&markdown[copied..]);
        if output.len() as u64 > MAX_SKILL_FILE_BYTES {
            return Err("Rewritten Markdown exceeds the skill file size limit.".into());
        }
        Ok(output.into_bytes())
    }
}

pub(super) fn prepare_markdown(
    root: &Path,
    rule_docs: &HashSet<String>,
    skill: &str,
    files: &mut SkillFiles,
) -> Result<(), String> {
    let local_files: HashSet<_> = files.keys().cloned().collect();
    let mut imports = RuleImports {
        skill,
        pending: BTreeSet::new(),
    };
    for (path, bytes) in files.iter_mut().filter(|(path, _)| path.ends_with(".md")) {
        let text = std::str::from_utf8(bytes).map_err(|_| format!("Invalid UTF-8 in `{path}`"))?;
        *bytes = imports
            .rewrite(path, text, Some(&local_files))
            .map_err(|err| format!("In skill `{skill}/{path}`: {err}"))?;
    }
    if !imports.pending.is_empty()
        && local_files.iter().any(|path| {
            let lower = path.to_ascii_lowercase();
            Path::new(&lower).starts_with(RULE_DESTINATION)
                || Path::new(RULE_DESTINATION).starts_with(&lower)
        })
    {
        return Err(format!(
            "Reserved rule destination `{RULE_DESTINATION}` is already in use."
        ));
    }
    // Use the staged keys as the visited set: rule indexes can link back to each other.
    while let Some(rule) = imports.pending.pop_first() {
        let key = format!("{RULE_DESTINATION}/{rule}");
        if files.contains_key(&key) {
            continue;
        }
        if files.len() >= MAX_SKILL_FILES_PER_SKILL {
            return Err(format!(
                "Skill including shared rules exceeds {MAX_SKILL_FILES_PER_SKILL} files."
            ));
        }
        let source = format!("rules/{rule}");
        if !rule_docs.contains(&source) {
            return Err(format!("Missing or non-regular shared rule: `{source}`"));
        }
        let text = read_rule(root, &source)?;
        let bytes = imports
            .rewrite(&source, &text, None)
            .map_err(|err| format!("In `{source}`: {err}"))?;
        files.insert(key, bytes);
    }
    Ok(())
}
