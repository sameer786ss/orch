pub mod attachments;
pub mod client;
pub mod compaction;
pub mod errors;
pub mod prompt;
pub mod runner;

pub use attachments::{build_user_message, AttachmentRef, BuiltUserMessage};
pub use client::{
    build_agent, build_client_with_http, build_client_with_middleware,
    build_gemini_client_with_http, build_gemini_client_with_middleware, generate_title,
    parse_thinking_effort, AgentInputs, BuiltAgent, ChatAgent, ChatClient, Effort, OutputClip,
    Usage, UtilityClient,
};
pub use compaction::{ChatRun, FinishAck, RunDeps, RunOutcome, RunParams, RunResult, SessionHook};
pub use errors::{humanize_llm_error, is_context_overflow};
pub use prompt::{build_preamble, build_system_prompt};
pub use runner::run_chat;
