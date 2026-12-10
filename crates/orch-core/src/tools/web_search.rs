use std::sync::Arc;

use rig::tool::{Tool, ToolContext, ToolExecutionError};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::traits::LlmProvider;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebSearchArgs {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_domains: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_domains: Option<Vec<String>>,
}

pub struct WebSearch {
    pub llm: Arc<dyn LlmProvider>,
}

impl Tool for WebSearch {
    const NAME: &'static str = "web_search";
    type Args = WebSearchArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Search the live web for up-to-date documentation, APIs, facts, news, and references. \
         Always runs with basic search depth and returns up to 5 relevant results with titles, URLs, and content snippets."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["query"],
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Concise search query describing the information to find."
                },
                "topic": {
                    "type": "string",
                    "enum": ["general", "news", "finance"],
                    "description": "Optional topic category ('general' by default)."
                },
                "include_domains": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional list of domains to restrict search results to (e.g. ['docs.rs', 'github.com'])."
                },
                "exclude_domains": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional list of domains to exclude from search results."
                }
            }
        })
    }

    async fn call(&self, _context: &mut ToolContext, mut args: Self::Args) -> Result<String, ToolExecutionError> {
        let query = args.query.trim().to_string();
        if query.is_empty() {
            return Err(ToolExecutionError::invalid_args("query must not be empty"));
        }
        args.query = query;
        if let Some(ref topic) = args.topic {
            let normalized = topic.trim().to_ascii_lowercase();
            if !matches!(normalized.as_str(), "general" | "news" | "finance") {
                return Err(ToolExecutionError::invalid_args(
                    "topic must be one of: 'general', 'news', 'finance'",
                ));
            }
            args.topic = Some(normalized);
        }
        let value = self
            .llm
            .web_search(args)
            .await
            .map_err(|e| ToolExecutionError::other(e.to_string()))?;
        serde_json::to_string_pretty(&value).map_err(|e| ToolExecutionError::other(e.to_string()))
    }
}
