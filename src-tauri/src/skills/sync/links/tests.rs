use super::*;
use std::os::unix::fs::symlink;
use tempfile::tempdir;

fn docs(body: &str) -> SkillFiles {
    SkillFiles::from([("SKILL.md".into(), body.as_bytes().to_vec())])
}

#[test]
fn rule_imports_reject_traversal_symlinks_non_markdown_and_local_collisions() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let rules = root.join("rules");
    fs::create_dir(&rules).unwrap();
    fs::write(root.join("outside.md"), "not a rule").unwrap();
    fs::write(rules.join("valid.md"), "valid").unwrap();
    fs::write(rules.join("raw.txt"), "text").unwrap();
    fs::write(rules.join(".hidden.md"), "hidden").unwrap();
    symlink(root.join("outside.md"), rules.join("link.md")).unwrap();
    symlink(root, rules.join("linked-dir")).unwrap();
    let tracked = HashSet::from([
        "rules/valid.md".into(),
        "rules/link.md".into(),
        "rules/linked-dir/outside.md".into(),
        "rules/raw.txt".into(),
        "rules/.hidden.md".into(),
    ]);
    for path in [
        "../../rules/valid.md",
        "/rules/valid.md",
        "{{REPO_ROOT}}/rules/../outside.md",
        "{{REPO_ROOT}}/rules//valid.md",
        "{{REPO_ROOT}}/rules/dir\\valid.md",
        "{{REPO_ROOT}}/rules/link.md",
        "{{REPO_ROOT}}/rules/linked-dir/outside.md",
        "{{REPO_ROOT}}/rules/raw.txt",
        "{{REPO_ROOT}}/rules/.hidden.md",
        "{{REPO_ROOT}}/outside.md",
        "{{REPO_ROOT}}/generated/agents/INDEX.md",
        "{{REPO_ROOT}}/generated/dcr/nested/SKILL.md",
        "{{REPO_ROOT}}/skills/dcr/../../outside.md",
    ] {
        let mut files = docs(&format!("[Rule]({path})"));
        assert!(
            prepare_markdown(root, &tracked, "demo", &mut files).is_err(),
            "{path}"
        );
        assert_eq!(files.len(), 1);
    }
    let mut files = docs("[Rule]({{REPO_ROOT}}/rules/valid.md)");
    files.insert(format!("{RULE_DESTINATION}/valid.md"), b"shadow".to_vec());
    assert!(prepare_markdown(root, &tracked, "demo", &mut files).is_err());
}

#[test]
fn rules_share_the_per_skill_file_and_byte_limits() {
    let tmp = tempdir().unwrap();
    let rule = tmp.path().join("rules/large.md");
    fs::create_dir(tmp.path().join("rules")).unwrap();
    fs::write(&rule, vec![b'x'; MAX_SKILL_FILE_BYTES as usize + 1]).unwrap();
    let tracked = HashSet::from(["rules/large.md".into()]);
    let mut files = docs("`{{REPO_ROOT}}/rules/large.md`");
    assert!(
        prepare_markdown(tmp.path(), &tracked, "demo", &mut files)
            .unwrap_err()
            .contains("size limit")
    );
    fs::write(&rule, "small").unwrap();
    let mut files = docs("[Rule]({{REPO_ROOT}}/rules/large.md)");
    for idx in 1..MAX_SKILL_FILES_PER_SKILL {
        files.insert(format!("file-{idx}"), Vec::new());
    }
    assert!(
        prepare_markdown(tmp.path(), &tracked, "demo", &mut files)
            .unwrap_err()
            .contains("files")
    );
}
