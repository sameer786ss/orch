use std::sync::Arc;

use rig::tool::{Tool, ToolContext, ToolExecutionError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::traits::LlmProvider;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorAction {
    Search,
    Schema,
    Execute,
    Connect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorToolCall {
    pub tool_slug: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorArgs {
    pub action: ConnectorAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toolkits: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_slugs: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<ConnectorToolCall>>,
}

pub struct Connector {
    pub llm: Arc<dyn LlmProvider>,
    pub platform: Option<String>,
}

impl Tool for Connector {
    const NAME: &'static str = "connector";
    type Args = ConnectorArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Discover, inspect schemas, authenticate, and execute external third-party app integrations \
         (GitHub, Gmail, Slack, Notion, Linear, Google Calendar, Jira, and 1,500+ toolkits) via four actions: \
         'search' (discover tools by natural-language use case), \
         'schema' (fetch input/output JSON schemas for specific tool_slugs), \
         'execute' (run one or more tools via tools: [{ tool_slug, arguments }]), and \
         'connect' (check connection status or generate an OAuth link for toolkits)."
            .to_string()
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["search", "schema", "execute", "connect"],
                    "description": "Operation to perform: 'search' to find tools, 'schema' to load input schemas for tool slugs, 'execute' to invoke one or more tools, or 'connect' to link/authenticate user accounts."
                },
                "query": {
                    "type": "string",
                    "description": "Natural-language use case when action is 'search' (e.g. 'list open pull requests in github' or 'send an email via gmail')."
                },
                "toolkits": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Toolkit slugs (e.g. ['github', 'slack']). Required when action is 'connect'; optional filter when action is 'search'."
                },
                "tool_slugs": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Exact tool slugs (e.g. ['GITHUB_LIST_PULL_REQUESTS']) when action is 'schema'."
                },
                "tools": {
                    "type": "array",
                    "description": "One or more tool invocations to execute when action is 'execute'.",
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": ["tool_slug"],
                        "properties": {
                            "tool_slug": {
                                "type": "string",
                                "description": "Exact tool slug to execute."
                            },
                            "arguments": {
                                "type": "object",
                                "description": "JSON object of input arguments matching the tool's schema."
                            }
                        }
                    }
                }
            }
        })
    }

    async fn call(&self, _context: &mut ToolContext, mut args: Self::Args) -> Result<String, ToolExecutionError> {
        match args.action {
            ConnectorAction::Search => {
                let query = args
                    .query
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ToolExecutionError::invalid_args("action 'search' requires a non-empty 'query'")
                    })?
                    .to_string();
                args.query = Some(query);
            }
            ConnectorAction::Schema => {
                let slugs: Vec<String> = args
                    .tool_slugs
                    .take()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                if slugs.is_empty() {
                    return Err(ToolExecutionError::invalid_args(
                        "action 'schema' requires a non-empty 'tool_slugs' array",
                    ));
                }
                args.tool_slugs = Some(slugs);
            }
            ConnectorAction::Execute => {
                let batch: Vec<ConnectorToolCall> = args
                    .tools
                    .take()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|mut item| {
                        let slug = item.tool_slug.trim().to_string();
                        if slug.is_empty() {
                            return None;
                        }
                        item.tool_slug = slug;
                        if item.arguments.is_null() {
                            item.arguments = json!({});
                        }
                        Some(item)
                    })
                    .collect();
                if batch.is_empty() {
                    return Err(ToolExecutionError::invalid_args(
                        "action 'execute' requires a non-empty 'tools' array",
                    ));
                }
                args.tools = Some(batch);
            }
            ConnectorAction::Connect => {
                let toolkits: Vec<String> = args
                    .toolkits
                    .take()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect();
                if toolkits.is_empty() {
                    return Err(ToolExecutionError::invalid_args(
                        "action 'connect' requires a non-empty 'toolkits' array",
                    ));
                }
                args.toolkits = Some(toolkits);
            }
        }

        let value = self
            .llm
            .connector(args, self.platform.as_deref())
            .await
            .map_err(|e| ToolExecutionError::other(e.to_string()))?;
        serde_json::to_string_pretty(&value).map_err(|e| ToolExecutionError::other(e.to_string()))
    }
}
