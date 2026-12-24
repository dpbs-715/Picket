use super::*;
use crate::actions::executor::OutputStats;

fn sample(text: &str) -> ControlledCliOutput {
    ControlledCliOutput {
        success: false,
        exit_code: Some(23),
        stdout: text.into(),
        stderr: "diagnostic\nlast".into(),
        extracted_links: vec![],
        stats: OutputStats {
            stdout_bytes: text.len() as u64,
            stderr_bytes: 15,
            ..Default::default()
        },
    }
}

#[test]
fn output_lookup_requires_a_failed_command_and_available_omitted_text() {
    let history = OutputHistory::default();
    let mut out = sample("one\ntwo");
    let args = json!({"output":{"stream":"stdout"}});
    let failed = history.cli_result(&out, &args);
    assert!(failed.content.contains("read_command_output: "));
    assert!(failed.content.contains("\"stream\":\"stderr\""));
    assert!(
        !history
            .cli_result(&out, &json!({}))
            .content
            .contains("read_command_output")
    );
    out.success = true;
    assert!(
        !history
            .cli_result(&out, &args)
            .content
            .contains("read_command_output")
    );
    history.close();
    out.success = false;
    let unavailable = history.cli_result(&out, &args);
    assert!(unavailable.content.contains("history unavailable"));
    assert!(!unavailable.content.contains("read_command_output"));
}

#[test]
fn one_capture_supports_streams_ranges_merged_search_context_and_full_unicode_pages() {
    let history = OutputHistory::default();
    let source = format!(
        "{}\nstart\nmatch a\nmatch b\nend\n{}",
        "文".repeat(50_000),
        "abc".repeat(10_000)
    );
    let command = sample(&source);
    let preview = history.preview(&command, None);
    assert!(preview.stdout.truncated && preview.stdout.text.contains("omitted"));
    assert!(!preview.stdout.text.contains("match a"));
    assert!(preview.stdout.text.starts_with('文') && preview.stdout.text.ends_with("abc"));
    assert!(!preview.stderr.truncated);
    let id = preview.id.unwrap();
    let read = |mut args: Value| {
        args["outputId"] = json!(id);
        let result = history.read(args);
        assert!(result.ok, "{}", result.content);
        serde_json::from_str::<Value>(&result.content).unwrap()
    };
    let found = read(json!({"search":"match", "context":1,"stream":"stdout"}));
    assert_eq!(
        found["stdout"]["text"],
        "2: start\n3: match a\n4: match b\n5: end\n"
    );
    assert!(found.get("stderr").is_none());
    assert_eq!(
        read(json!({"offset":3,"limit":2}))["stdout"]["text"],
        "match a\nmatch b\n"
    );
    assert_eq!(
        read(json!({"offset":1,"limit":1,"charOffset":49999}))["stdout"]["text"],
        "文\n"
    );
    let err = read(json!({"stream":"stderr","tail":1}));
    assert!(
        !err["stderr"]["text"]
            .as_str()
            .unwrap()
            .contains("diagnostic")
    );
    assert!(err["stderr"]["text"].as_str().unwrap().ends_with("last"));
    assert!(err.get("stdout").is_none());
    let args = json!({"outputId":id});
    assert!(OutputHistory::default().read(args.clone()).is_error);
    history.close();
    assert!(history.read(args).is_error);
    assert!(history.preview(&command, None).id.is_none());
}

#[test]
fn search_finds_matches_deep_in_a_single_line_and_reports_incomplete_history() {
    let history = OutputHistory::default();
    let mut out = sample(&format!("{}needle", "大".repeat(60_000)));
    out.stats.stdout_incomplete = true;
    let id = history.preview(&out, None).id.unwrap();
    let result = history.read(json!({"outputId":id, "search":"needle"}));
    let content: Value = serde_json::from_str(&result.content).unwrap();
    assert!(
        content["stdout"]["text"]
            .as_str()
            .unwrap()
            .contains("needle")
    );
    assert_eq!(content["stdout"]["historyIncomplete"], true);
    assert_eq!(content["stderr"]["historyIncomplete"], false);
}

#[test]
fn small_outputs_are_whole_and_old_output_ids_do_not_alias_new_entries() {
    let store = OutputHistory::default();
    let command = sample("ok\nline2\nline3");
    let whole = store.preview(&command, None);
    assert_eq!(whole.stdout.text, command.stdout);
    assert!(!whole.stdout.truncated);
    let first = whole.id.unwrap();
    for _ in 0..MAX_ENTRIES {
        let view = store.preview(&command, Some(&json!({"head":1,"tail":1})));
        assert!(view.stdout.truncated);
        assert!(!view.stdout.text.contains("line2"));
        assert_ne!(view.id.as_deref(), Some(first.as_str()));
    }
    assert!(store.read(json!({"outputId":first})).is_error);
    assert!(store.read(json!({"outputId":"../../manifest"})).is_error);
}
