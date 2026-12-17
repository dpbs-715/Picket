use super::*;

const RULE: &str = "references/picket-rules/engineering/RULES.md";
const TOPIC: &str = "references/picket-rules/engineering/topics/scope.md";

fn save_skill(repo: &Path, name: &str, body: &str) {
    let dir = repo.join("skills").join(name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Test skill\n---\n\n{body}\n"),
    )
    .unwrap();
}

fn publish(repo: &Path) {
    git(repo, &["add", "skills", "rules"]);
    git(repo, &["commit", "-m", "test: update skill documents"]);
}

fn request(repo: &Path) -> SyncSkillsRequest {
    SyncSkillsRequest {
        source_repo: Some(repo.to_string_lossy().into_owned()),
        locale: LanguageKind::En,
    }
}

fn selection(names: &[&str]) -> UpdateEnabledSkillsRequest {
    UpdateEnabledSkillsRequest {
        enabled_skills: names.iter().map(|name| name.to_string()).collect(),
        locale: LanguageKind::En,
    }
}

#[tokio::test]
async fn sync_packages_only_reachable_rules_and_isolates_incompatible_skills() {
    let (_source, repo, _) = create_sample_skills_repo();
    let data = TempDir::new().unwrap();
    let rules = repo.join("rules/engineering");
    fs::create_dir_all(rules.join("topics")).unwrap();
    fs::write(
        rules.join("RULES.md"),
        "[Scope](topics/scope.md#scope)\n[Optional](../../skills/before-you-build/SKILL.md)",
    )
    .unwrap();
    fs::write(rules.join("topics/scope.md"), "v1 [Back](../RULES.md)").unwrap();
    fs::write(rules.join("unused.md"), "not referenced").unwrap();
    save_skill(
        &repo,
        "dcr",
        "[Rules](<{{REPO_ROOT}}/rules/engineering/RULES.md#scope> \"title\")\n`{{REPO_ROOT}}/rules/engineering/RULES.md`",
    );
    save_skill(
        &repo,
        "before-you-build",
        "[Scope](../../rules/engineering/topics/scope.md)",
    );
    publish(&repo);
    let manager = SkillManager::default();
    let sync = request(&repo);
    let dir = data.path();
    let result = manager.sync_skills(dir, &sync).await.unwrap();
    let skipped = result
        .skills
        .iter()
        .find(|s| s.name == "before-you-build")
        .unwrap();
    assert!(!skipped.enabled);
    assert_eq!(skipped.file_count, 0);
    assert!(
        skipped
            .unavailable_reason
            .as_deref()
            .unwrap()
            .contains("escapes skill directory")
    );
    assert!(!dir.join("skills/before-you-build").exists());
    assert!(
        manager
            .set_enabled_skills(dir, &selection(&[" before-you-build "]))
            .await
            .is_err()
    );
    assert_eq!(SkillManager::default().get_state(dir).await, result);

    let snapshot = RuntimeSkillSnapshot::load_from_data_dir(dir);
    let dcr = snapshot.read_doc("dcr", "SKILL.md").unwrap().unwrap();
    assert!(dcr.contains(&format!("[Rules](<skill://dcr/{RULE}#scope> \"title\")")));
    assert!(dcr.contains(&format!("`skill://dcr/{RULE}`")));
    let index = snapshot.read_doc("dcr", RULE).unwrap().unwrap();
    assert!(index.contains(&format!("[Scope](skill://dcr/{TOPIC}#scope)")));
    assert!(index.contains("{{REPO_ROOT}}/skills/before-you-build/SKILL.md"));
    assert!(
        snapshot
            .read_doc("before-you-build", "SKILL.md")
            .unwrap()
            .is_none()
    );
    assert!(snapshot.read_doc("commit", RULE).unwrap().is_none());
    assert!(
        snapshot
            .read_doc("dcr", "references/picket-rules/engineering/unused.md")
            .unwrap()
            .is_none()
    );
    assert_eq!(
        fs::metadata(dir.join("skills/dcr").join(TOPIC))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(
        result
            .skills
            .iter()
            .find(|s| s.name == "dcr")
            .unwrap()
            .reference_count,
        3
    );

    // Repairing an optional skill permits activation, but must not silently enable it.
    save_skill(
        &repo,
        "before-you-build",
        "[Scope](<{{REPO_ROOT}}/rules/engineering/topics/scope.md>)",
    );
    fs::write(
        rules.join("RULES.md"),
        "[Scope](topics/scope.md)\n[Optional](../../generated/before-you-build/SKILL.md)",
    )
    .unwrap();
    fs::write(rules.join("topics/scope.md"), "v2").unwrap();
    publish(&repo);
    let repaired = manager.sync_skills(dir, &sync).await.unwrap();
    assert!(
        repaired
            .skills
            .iter()
            .any(|s| s.name == "before-you-build" && !s.enabled && s.unavailable_reason.is_none())
    );
    let active = manager
        .set_enabled_skills(dir, &selection(&["dcr", "before-you-build"]))
        .await
        .unwrap();
    assert_eq!(
        snapshot.read_doc("dcr", TOPIC).unwrap().unwrap(),
        format!("v1 [Back](skill://dcr/{RULE})")
    );
    let live = RuntimeSkillSnapshot::load_from_data_dir(dir);
    assert!(
        live.read_doc("dcr", RULE)
            .unwrap()
            .unwrap()
            .contains("{{REPO_ROOT}}/skills/before-you-build/SKILL.md")
    );
    assert!(
        live.read_doc("before-you-build", "SKILL.md")
            .unwrap()
            .unwrap()
            .contains(&format!("<skill://before-you-build/{TOPIC}>"))
    );
    assert_eq!(
        live.read_doc("before-you-build", TOPIC).unwrap(),
        Some("v2")
    );

    save_skill(
        &repo,
        "before-you-build",
        "[Missing]({{REPO_ROOT}}/rules/missing.md)",
    );
    fs::write(rules.join("topics/scope.md"), "v3").unwrap();
    publish(&repo);
    let error = manager.sync_skills(dir, &sync).await.unwrap_err();
    assert!(error.contains("before-you-build") && error.contains("missing.md"));
    assert_eq!(manager.get_state(dir).await, active);
    assert_eq!(
        RuntimeSkillSnapshot::load_from_data_dir(dir)
            .read_doc("dcr", TOPIC)
            .unwrap(),
        Some("v2")
    );
    manager
        .set_enabled_skills(dir, &selection(&["dcr"]))
        .await
        .unwrap();
    let updated = manager.sync_skills(dir, &sync).await.unwrap();
    assert!(
        updated
            .skills
            .iter()
            .any(|s| s.name == "before-you-build" && s.unavailable_reason.is_some())
    );
    assert_eq!(
        RuntimeSkillSnapshot::load_from_data_dir(dir)
            .read_doc("dcr", TOPIC)
            .unwrap(),
        Some("v3")
    );
}

#[tokio::test]
async fn rejects_git_symlink_rules_even_when_checkout_materializes_them_as_text() {
    let (_source, repo, _) = create_sample_skills_repo();
    let data = TempDir::new().unwrap();
    fs::create_dir(repo.join("rules")).unwrap();
    std::os::unix::fs::symlink("../skills/dcr/SKILL.md", repo.join("rules/link.md")).unwrap();
    save_skill(&repo, "dcr", "[Link]({{REPO_ROOT}}/rules/link.md)");
    publish(&repo);
    let result = SkillManager::default()
        .sync_skills(data.path(), &request(&repo))
        .await;
    assert!(
        result.is_err(),
        "A symlink is not a shared Markdown document"
    );
    assert!(!data.path().join("skills").exists());
}

#[tokio::test]
async fn sync_keeps_enabled_skills_when_a_required_rule_or_entry_breaks() {
    let (_source, repo, _) = create_sample_skills_repo();
    let data = TempDir::new().unwrap();
    let manager = SkillManager::default();
    let sync = request(&repo);
    let original = manager.sync_skills(data.path(), &sync).await.unwrap();
    fs::create_dir_all(repo.join("rules")).unwrap();
    save_skill(&repo, "dcr", "[Rule]({{REPO_ROOT}}/rules/index.md)");
    fs::write(repo.join("rules/index.md"), "[Outside](../private.md)").unwrap();
    fs::write(repo.join("private.md"), "not a rule").unwrap();
    git(&repo, &["add", "private.md"]);
    publish(&repo);
    assert!(
        manager
            .sync_skills(data.path(), &sync)
            .await
            .unwrap_err()
            .contains("private.md")
    );
    assert_eq!(manager.get_state(data.path()).await, original);
    fs::write(repo.join("skills/dcr/SKILL.md"), "invalid").unwrap();
    publish(&repo);
    assert!(
        manager
            .sync_skills(data.path(), &sync)
            .await
            .unwrap_err()
            .contains("frontmatter")
    );
    assert_eq!(manager.get_state(data.path()).await, original);
}
