use super::ActionToolContext;
use crate::{
    actions::{
        submit_worktree::{Insertion, InsertionOrder},
        types::{MessageQuestionItem, MessageQuestionOption, MessageTone, MessageUserRequest},
    },
    i18n::actions::submit::insertion_copy,
};
use std::sync::atomic::{AtomicU64, Ordering};

// This is a semantic choice, not a generic write approval. Even Always Allow must
// ask. No tool parameter, remembered answer or checkpoint can specify an order.
pub(super) async fn choose_order(
    ctx: &ActionToolContext,
    insertion: Insertion,
) -> Option<InsertionOrder> {
    static NEXT_CHOICE: AtomicU64 = AtomicU64::new(1);
    let id = format!("insertion-{}", NEXT_CHOICE.fetch_add(1, Ordering::Relaxed));
    let copy = insertion_copy(
        ctx.locale,
        &insertion.path,
        insertion.line,
        insertion.target_lines,
        insertion.selected_lines,
    );
    let option = |id: &str, label: &str| MessageQuestionOption {
        id: id.into(),
        label: label.into(),
        description: String::new(),
        recommended: None,
        preview: None,
    };
    let question = MessageUserRequest {
        title: Some(copy.title.into()),
        subtitle: None,
        tone: Some(MessageTone::Warning),
        blocks: None,
        links: None,
        context: None,
        questions: Some(vec![MessageQuestionItem {
            id: id.clone(),
            header: copy.title.into(),
            question: copy.question,
            options: vec![
                option("target-first", copy.target_first),
                option("selected-first", copy.selected_first),
                option("stop", copy.stop),
            ],
            multi_select: None,
        }]),
    };
    let response = ctx.request_host_confirmation(&id, question).await.ok()?;
    let [answer] = response.answers.as_slice() else {
        return None;
    };
    if response.cancelled || answer.question_id != id || answer.selected_option_ids.len() != 1 {
        return None;
    }
    match answer.selected_option_ids[0].as_str() {
        "target-first" => Some(InsertionOrder::TargetFirst),
        "selected-first" => Some(InsertionOrder::SelectedFirst),
        _ => None,
    }
}
