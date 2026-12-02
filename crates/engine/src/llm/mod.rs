pub mod attachments;
pub mod client;
pub mod compaction;
pub mod errors;
pub mod prompt;
pub mod runner;

pub use attachments::{build_user_message, collect_mentioned_paths, BuiltUserMessage};
pub use client::{
    build_agent, build_client_with_http, build_client_with_middleware, gemini_usage_of,
    parse_thinking_effort, AgentInputs, ChatAgent, ChatClient, Effort, OutputClip, Usage,
};
pub use compaction::{
    ChatRun, FinishAck, RunCursor, RunDeps, RunOutcome, RunParams, RunResult, SessionHook,
};
pub use errors::{humanize_llm_error, is_context_overflow};
pub use prompt::{build_preamble, load_workspace_rules};
pub use runner::run_chat;
