use std::sync::Arc;

use rig::agent::{Agent, AgentBuilder, AgentHook, HookContext, OutcomeAction, OutcomeEvent};
pub use rig::completion::{Effort, Usage};
use rig::completion::Reasoning;
use rig::providers::openai::extension::{OpenAiOptions, ReasoningSummary};
use rig::rig_reqwest::ReqwestMiddlewareClient;
use rig::tool::DynamicTool;

use crate::config;
use crate::llm::prompt::{build_preamble, load_workspace_rules};
use crate::models::ModelInfo;
use crate::tools::ToolContext;
use crate::util::clip_middle;

pub type ChatClient = rig::providers::openai::OpenAI;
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
        "minimal" => Ok(Effort::Minimal),
        "low" => Ok(Effort::Low),
        "medium" => Ok(Effort::Medium),
        "high" => Ok(Effort::High),
        "xhigh" => Ok(Effort::XHigh),
        "max" => Ok(Effort::Max),
        other => Err(format!("Unsupported thinking effort '{other}' for model '{}'", model.id)),
    }
}

pub struct AgentInputs<'a> {
    pub client: &'a ChatClient,
    pub model: &'a ModelInfo,
    pub tools: &'a ToolContext,
    pub workspace: Option<&'a str>,
    pub environment_note: Option<&'a str>,
    pub connector_tools: Vec<DynamicTool>,
    pub thinking_effort: Effort,
    pub skills: Arc<[crate::skills::Skill]>,
}

pub async fn build_agent(inputs: AgentInputs<'_>) -> ChatAgent {
    let workspace_rules = if inputs.workspace.is_some() {
        load_workspace_rules(inputs.tools.ops.as_ref()).await
    } else {
        None
    };
    let preamble = build_preamble(
        &inputs.skills,
        inputs.workspace,
        inputs.environment_note,
        workspace_rules.as_deref(),
        !inputs.connector_tools.is_empty(),
    );
    let ctx = inputs.tools;
    let model = inputs.client.completion(inputs.model.id.as_str());
    let mut builder = AgentBuilder::new(model)
        .preamble(preamble)
        .reasoning(Reasoning::Effort(inputs.thinking_effort))
        .provider_option(
            OpenAiOptions::new()
                .store(false)
                .reasoning_summary(ReasoningSummary::Auto),
        )
        .tool(ctx.list_dir())
        .tool(ctx.view_file())
        .tool(ctx.read_skill())
        .tool(ctx.write_to_file())
        .tool(ctx.replace_file_content())
        .tool(ctx.search_workspace())
        .tool(ctx.search())
        .tool(ctx.execute_bash())
        .tool(ctx.get_command_status())
        .tool(ctx.stop_command())
        .dynamic_tools(inputs.connector_tools)
        .add_hook(OutputClip);
    if inputs.model.max_tokens > 0 {
        builder = builder.max_tokens(inputs.model.max_tokens);
    }
    builder.build()
}

pub struct OutputClip;

impl AgentHook for OutputClip {
    async fn on_outcome(&self, _ctx: &HookContext, event: OutcomeEvent<'_>) -> OutcomeAction {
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
