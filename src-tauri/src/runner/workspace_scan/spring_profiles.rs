use super::{canonical_subdir_inside, is_regular_file_inside, is_safe_identifier};
use crate::runner::types::{
    DiscoveredRunCommand, MAX_RUN_COMMAND_TEXT_CHARS, MAX_RUN_COMMANDS_PER_REPO,
    SpringProfileCommand, normalize_run_cwd,
};
use std::{collections::BTreeSet, fs, path::Path};

const MAX_RESOURCE_ENTRIES: usize = 512;

// Only resolve a single direct build target. A pipeline, reactor-wide selection or
// custom script cannot safely accept a profile argument on its last shell word.
fn spring_target(command: &str) -> Option<(String, &'static str)> {
    if command
        .bytes()
        .any(|b| !b.is_ascii_alphanumeric() && !b" \t./_:=+-".contains(&b))
    {
        return None;
    }
    let mut words = command.split_ascii_whitespace();
    let tool = words.next()?.rsplit('/').next()?;
    let mut module = None;
    let mut argument = None;
    while let Some(word) = words.next() {
        if word.starts_with("-Dspring-boot.run.")
            || word.starts_with("-Dspring.profiles.")
            || word.starts_with("--args")
            || word == "--"
        {
            return None;
        }
        match tool {
            "mvn" | "mvnw" => {
                if word == "spring-boot:run" {
                    argument = Some("-Dspring-boot.run.profiles=");
                }
                let target = match word {
                    "-pl" | "--projects" | "-f" | "--file" => Some(words.next()?),
                    _ => word
                        .strip_prefix("--projects=")
                        .or_else(|| word.strip_prefix("-pl=")),
                };
                if let Some(target) = target {
                    let path = target.strip_suffix("/pom.xml").unwrap_or(target);
                    if path.contains(':') || module.replace(path.to_owned()).is_some() {
                        return None;
                    }
                }
            }
            "gradle" | "gradlew" => {
                if matches!(word, "-p" | "--project-dir") {
                    module = Some(words.next()?.to_owned());
                } else if word == "bootRun" || word.ends_with(":bootRun") {
                    if argument.is_some() {
                        return None;
                    }
                    if let Some(path) = word.strip_suffix(":bootRun").filter(|p| !p.is_empty()) {
                        if module.is_some() {
                            return None;
                        }
                        module = Some(path.trim_start_matches(':').replace(':', "/"));
                    }
                    argument = Some("--args=--spring.profiles.active=");
                }
            }
            _ => return None,
        }
    }
    Some((
        normalize_run_cwd(module.as_deref())
            .ok()?
            .unwrap_or_default(),
        argument?,
    ))
}

fn profile_name(file_name: &str) -> Option<&str> {
    let (stem, ext) = file_name.rsplit_once('.')?;
    if !matches!(ext, "yml" | "yaml" | "properties") {
        return None;
    }
    let name = stem
        .strip_prefix("application-")
        .or_else(|| stem.strip_prefix("bootstrap-"))?;
    (is_safe_identifier(name)
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.ends_with(|c: char| c.is_ascii_alphanumeric()))
    .then_some(name)
}

/// Bind options to each service, not to the repository-wide union. Profile files
/// often contain secrets; only inspect filenames and never send them to the model.
pub(in crate::runner) fn attach_spring_profiles(
    root: &Path,
    commands: &mut [DiscoveredRunCommand],
) {
    let Ok(root) = fs::canonicalize(root) else {
        return;
    };
    for item in commands {
        let Some((module, flag)) = spring_target(&item.command) else {
            continue;
        };
        let directory = root.join(item.cwd.as_deref().unwrap_or("")).join(module);
        let Some((resources, _)) =
            canonical_subdir_inside(&root, &directory.join("src/main/resources"))
        else {
            continue;
        };
        let mut names = BTreeSet::new();
        for path in [resources.clone(), resources.join("config")] {
            let Some((dir, _)) = canonical_subdir_inside(&resources, &path) else {
                continue;
            };
            let Ok(entries) = fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.take(MAX_RESOURCE_ENTRIES).flatten() {
                let filename = entry.file_name();
                if let Some(name) = filename.to_str().and_then(profile_name)
                    && is_regular_file_inside(&resources, &entry.path())
                {
                    names.insert(name.to_owned());
                }
            }
        }
        let profiles: Vec<_> = names
            .into_iter()
            .take(MAX_RUN_COMMANDS_PER_REPO)
            .filter_map(|profile| {
                let command = format!("{} {flag}{profile}", item.command);
                (command.len() <= MAX_RUN_COMMAND_TEXT_CHARS)
                    .then_some(SpringProfileCommand { profile, command })
            })
            .collect();
        item.spring_profiles = (!profiles.is_empty()).then_some(profiles);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(command: &str) -> DiscoveredRunCommand {
        serde_json::from_value(serde_json::json!({"label":"Service", "command":command, "description":"", "category":"dev"})).unwrap()
    }

    #[test]
    fn offers_only_the_profiles_in_each_services_resources() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        let agg = root.join("agg/src/main/resources");
        let meta = root.join("services/meta/src/main/resources");
        fs::create_dir_all(agg.join("config")).unwrap();
        fs::create_dir_all(&meta).unwrap();
        for file in [
            "application.yaml",
            "application-dev.yml",
            "bootstrap-dev.properties",
            "config/application-test.yaml",
            "application-$(bad).yml",
            "application-local.yaml.bak",
            ".env",
        ] {
            fs::write(agg.join(file), "not read").unwrap();
        }
        fs::write(meta.join("application-pg.yaml"), "not read").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            meta.join("application-pg.yaml"),
            agg.join("application-linked.yaml"),
        )
        .unwrap();
        let mut commands = [
            candidate("./mvnw -pl agg spring-boot:run"),
            candidate("./gradlew :services:meta:bootRun"),
            candidate("mvn spring-boot:run"),
            candidate("mvn install"),
            candidate("mvn -pl ../agg spring-boot:run"),
            candidate("mvn -pl agg spring-boot:run && echo ok"),
        ];
        commands[2].cwd = Some("agg".into());
        attach_spring_profiles(&root, &mut commands);
        let variants = commands[0].spring_profiles.as_ref().unwrap();
        assert_eq!(
            variants
                .iter()
                .map(|p| p.profile.as_str())
                .collect::<Vec<_>>(),
            ["dev", "test"]
        );
        assert_eq!(
            variants[0].command,
            "./mvnw -pl agg spring-boot:run -Dspring-boot.run.profiles=dev"
        );
        let gradle = commands[1].spring_profiles.as_ref().unwrap();
        assert_eq!(gradle.len(), 1);
        assert_eq!(
            gradle[0].command,
            "./gradlew :services:meta:bootRun --args=--spring.profiles.active=pg"
        );
        assert_eq!(commands[2].spring_profiles.as_ref().unwrap().len(), 2);
        assert!(commands[3..].iter().all(|c| c.spring_profiles.is_none()));
    }
}
