pub use orch_protocol::events::{
    ChatEvent, HistoryUserPart, ToolDisplayInfo, ToolIcon, TurnUsage,
};
use rig::completion::Usage;

pub trait TurnUsageExt {
    fn from_rig(usage: &Usage) -> Option<TurnUsage>;
}

impl TurnUsageExt for TurnUsage {
    fn from_rig(usage: &Usage) -> Option<TurnUsage> {
        Some(TurnUsage {
            context_tokens: usage.context_tokens()?,
            input_tokens: usage.input_tokens.unwrap_or(0),
            output_tokens: usage.output_tokens.unwrap_or(0),
            cached_tokens: usage.cached_input_tokens.unwrap_or(0),
            reasoning_tokens: usage.reasoning_tokens.unwrap_or(0),
        })
    }
}

pub trait EventSink: Send + Sync {
    fn send(&self, event: ChatEvent);
}
