use std::time::Duration;

use rig::agent::{Agent, AgentBuilder, AgentHook, HookContext, OutcomeAction, OutcomeEvent};
use rig::catalog::ModelFacts;
use rig::completion::{CompletionRequest, GenerationOptions, Message, OnUnsupported, Reasoning};
pub use rig::completion::{Effort, Usage};
use rig::operation::Completion;
use rig::rig_reqwest::ReqwestMiddlewareClient;
use rig::tool::{tool_definition, DynamicTool, Tool};
use rig::DynModel;
use rig_memory::{summary_text, HeuristicTokenCounter};
use rig_tools::{Delete, Edit, List, Read, Search, Shell, Write};

use crate::config;
use crate::error::{AppError, AppResult};
use crate::llm::prompt::build_preamble;
use crate::models::ModelInfo;
use crate::tools::ToolContext;
use crate::util::clip_middle;

pub type ChatClient = rig::providers::openai::OpenAI;
pub type UtilityClient = rig::providers::gemini::Gemini;
pub type ChatAgent = Agent;

pub fn build_client_with_middleware<M>(base_url: impl Into<String>, auth: M) -> ChatClient
where
    M: reqwest_middleware::Middleware + Send + Sync + 'static,
{
    let client = reqwest_middleware::ClientBuilder::new(crate::util::streaming_http_client())
        .with(crate::util::retry_middleware())
        .with(auth)
        .build();
    rig::providers::openai::OpenAIConfig::new("")
        .with_base_url(base_url)
        .connect(ReqwestMiddlewareClient::from(client))
}

pub fn build_client_with_http<H>(base_url: impl Into<String>, http: H) -> ChatClient
where
    H: rig::http_client::HttpClientExt + Clone + 'static,
{
    rig::providers::openai::OpenAIConfig::new("")
        .with_base_url(base_url)
        .connect(http)
}

pub fn build_gemini_client_with_middleware<M>(
    base_url: impl Into<String>,
    auth: M,
) -> UtilityClient
where
    M: reqwest_middleware::Middleware + Send + Sync + 'static,
{
    let client = reqwest_middleware::ClientBuilder::new(crate::util::http_client())
        .with(crate::util::retry_middleware())
        .with(auth)
        .build();
    rig::providers::gemini::GeminiConfig::new("")
        .with_base_url(base_url)
        .connect(ReqwestMiddlewareClient::from(client))
}

pub fn build_gemini_client_with_http<H>(base_url: impl Into<String>, http: H) -> UtilityClient
where
    H: rig::http_client::HttpClientExt + Clone + 'static,
{
    rig::providers::gemini::GeminiConfig::new("")
        .with_base_url(base_url)
        .connect(http)
}

pub fn parse_thinking_effort(effort: &str, model: &ModelInfo) -> Result<Effort, String> {
    let trimmed = effort.trim();
    let selected = if trimmed.is_empty() { model.default_thinking_effort() } else { trimmed };
    if !model.thinking_efforts.iter().any(|a| a.eq_ignore_ascii_case(selected)) {
        return Err(format!(
            "Unsupported thinking effort '{}' for model '{}'; supported values: {}",
            trimmed,
            model.id,
            model.thinking_efforts.join(", ")
        ));
    }
    match selected.to_ascii_lowercase().as_str() {
        "low" => Ok(Effort::Low),
        "medium" => Ok(Effort::Medium),
        "high" => Ok(Effort::High),
        other => Err(format!("Unsupported thinking effort '{other}' for model '{}'", model.id)),
    }
}

pub struct AgentInputs<'a> {
    pub client: &'a ChatClient,
    pub session_id: &'a str,
    pub model: &'a ModelInfo,
    pub tools: &'a ToolContext,
    pub workspace: Option<&'a str>,
    pub environment_note: Option<&'a str>,
    pub connector_tools: Vec<DynamicTool>,
    pub thinking_effort: Effort,
}

pub struct BuiltAgent {
    pub agent: ChatAgent,
    pub overhead_tokens: u64,
}

pub async fn build_agent(inputs: AgentInputs<'_>) -> BuiltAgent {
    let ctx = inputs.tools;
    let has_workspace = inputs.workspace.is_some() && ctx.base.is_some();

    let mut connector_tools = inputs.connector_tools;
    connector_tools.sort_by(|a, b| a.definition().name.cmp(&b.definition().name));
    let connector_tool_names: Vec<String> = connector_tools
        .iter()
        .map(|dt| dt.definition().name)
        .collect();
    let connector_name_refs: Vec<&str> = connector_tool_names.iter().map(String::as_str).collect();

    let active_workspace = has_workspace.then_some(inputs.workspace).flatten();
    let preamble = build_preamble(
        active_workspace,
        inputs.environment_note,
        &connector_name_refs,
    );

    let counter = HeuristicTokenCounter::default();
    let mut overhead_tokens = counter.count(&Message::System { content: preamble.clone() }) as u64;

    let mut model = inputs
        .client
        .chat(inputs.model.id.as_str())
        .with_idle_timeout(Some(Duration::from_secs(config::STREAM_CHUNK_TIMEOUT_SECS)));
    if let Some(spec) = crate::models::model_spec_from_info(inputs.model) {
        model.wire = model.wire.with_facts(ModelFacts::new(spec));
    }
    let options = GenerationOptions::new()
        .reasoning(Reasoning::Effort(inputs.thinking_effort))
        .parallel_tool_calls(true)
        .cache_key(inputs.session_id)
        .on_unsupported(OnUnsupported::Ignore);
    let mut builder = AgentBuilder::new(model)
        .preamble(preamble)
        .options(options)
        .accept_unknown_finish_reasons(true)
        .add_hook(OutputClip);

    // Register static built-in tools FIRST in fixed canonical order so their schema prefix
    // stays byte-identical across turns and sessions even when dynamic MCP tools change.
    if has_workspace {
        let read = ctx.read();
        let write = ctx.write();
        let edit = ctx.edit();
        let delete = ctx.delete();
        let list = ctx.list();
        let search = ctx.search();
        let shell = ctx.shell();
        for def in [
            tool_definition(&read),
            tool_definition(&write),
            tool_definition(&edit),
            tool_definition(&delete),
            tool_definition(&list),
            tool_definition(&search),
            tool_definition(&shell),
        ] {
            overhead_tokens = overhead_tokens.saturating_add(counter.count_tool(&def) as u64);
        }
        builder = builder
            .tool(read)
            .tool(write)
            .tool(edit)
            .tool(delete)
            .tool(list)
            .tool(search)
            .tool(shell);
    }

    // Register canonically sorted dynamic MCP tools AFTER built-in tools.
    for dt in &connector_tools {
        overhead_tokens = overhead_tokens.saturating_add(counter.count_tool(&dt.definition()) as u64);
    }
    if !connector_tools.is_empty() {
        builder = builder.dynamic_tools(connector_tools);
    }

    builder = builder.max_tokens(crate::models::DEFAULT_MAX_OUTPUT_TOKENS);
    BuiltAgent {
        agent: builder.build(),
        overhead_tokens,
    }
}

pub async fn generate_title(model: &DynModel<Completion>, prompt: &str) -> AppResult<String> {
    let clipped = crate::util::truncate_chars(prompt.trim(), 1500);
    let request = CompletionRequest::new(Message::user(clipped))
        .preamble(
            "Generate a concise 3-6 word title for this conversation based on the user message. \
             Output only the title with no quotes, punctuation, or explanation."
                .to_string(),
        )
        .options(GenerationOptions::new().reasoning(Reasoning::Effort(Effort::Minimal)))
        .max_tokens(128);
    let response = model
        .call(request)
        .await
        .map_err(|e| AppError::bad_gateway(format!("title request failed: {e}")))?;
    let raw = summary_text(&response, "title")
        .map_err(|e| AppError::bad_gateway(e.to_string()))?;
    Ok(rig_memory::title_of(&raw))
}

const BUILTIN_TOOLS: &[&str] = &[
    Read::NAME,
    Write::NAME,
    Edit::NAME,
    Delete::NAME,
    List::NAME,
    Search::NAME,
    Shell::NAME,
];

pub struct OutputClip;

impl AgentHook for OutputClip {
    async fn on_outcome(&self, _ctx: &HookContext, event: OutcomeEvent<'_>) -> OutcomeAction {
        if event.tool_name().is_some_and(|name| BUILTIN_TOOLS.contains(&name)) {
            return OutcomeAction::proceed();
        }
        if let Some(result) = event.tool_result()
            && (result.output().as_text().is_some() || result.output().as_json().is_some())
        {
            let rendered = result.output().render();
            if rendered.chars().count() > config::MAX_TOOL_OUTPUT_CHARS {
                return OutcomeAction::rewrite_tool_result(
                    &event,
                    clip_middle(&rendered, config::MAX_TOOL_OUTPUT_CHARS),
                );
            }
        }
        OutcomeAction::proceed()
    }
}
