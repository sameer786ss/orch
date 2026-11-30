use rig::conversation::Conversation;
use rig::message::ToolResultContent;

use crate::config;

pub fn is_safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= config::SESSION_ID_MAX_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn render_tool_result<'a>(content: impl IntoIterator<Item = &'a ToolResultContent>) -> String {
    content
        .into_iter()
        .filter_map(|part| match part {
            ToolResultContent::Text(t) => Some(t.text.as_str()),
            _ => None,
        })
        .collect()
}

/// Compute the number of canonical model messages replaced up to `end` directly from
/// `conversation.messages()` boundaries rather than indexing `entries()`.
pub fn replaced_message_count(conversation: &Conversation, end: usize) -> usize {
    end.min(conversation.messages().len())
}
