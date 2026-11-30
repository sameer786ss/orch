use std::sync::Arc;

use rig::completion::ToolAnnotations;
use rig::message::ToolName;
use rig::tool::{DynamicTool, ToolExecutionError, ToolOutput};
use serde_json::{Map, Value};

use crate::connector_tools::client::{ComposioError, ComposioTransport, ToolWire};
use crate::error::{AppError, AppResult};

const ACCOUNT_NOT_FOUND_CODE: &str = "ActionExecute_ConnectedAccountNotFound";

#[derive(Debug, Clone)]
pub struct ToolSpec {
    pub slug: Arc<str>,
    pub description: Arc<str>,
    pub parameters: Arc<Value>,
    pub annotations: ToolAnnotations,
}

impl ToolSpec {
    pub fn from_wire(wire: ToolWire) -> Result<Self, String> {
        let description = if wire.description.trim().is_empty() {
            wire.name
        } else {
            wire.description
        };
        Ok(Self {
            parameters: Arc::new(native_parameters(wire.input_parameters)?),
            annotations: annotations_from_tags(&wire.tags),
            slug: wire.slug.into(),
            description: description.into(),
        })
    }

    pub fn to_tool(
        self: &Arc<Self>,
        client: Arc<dyn ComposioTransport>,
        session_id: Arc<str>,
    ) -> AppResult<DynamicTool> {
        let name = ToolName::new(self.slug.to_string())
            .map_err(|_| AppError::Connector("a connector tool has an empty name".to_string()))?;
        let slug = self.slug.clone();
        let tool = DynamicTool::new(
            name,
            self.description.to_string(),
            (*self.parameters).clone(),
            move |arguments| {
                let client = client.clone();
                let session_id = session_id.clone();
                let slug = slug.clone();
                Box::pin(async move {
                    let outcome = client
                        .execute_session_tool(&session_id, &slug, arguments)
                        .await
                        .map_err(execution_error)?;
                    if !outcome.successful {
                        return Err(ToolExecutionError::provider(outcome.error.unwrap_or_else(
                            || "the connector action failed without an error message".to_string(),
                        )));
                    }
                    Ok(ToolOutput::json(outcome.data))
                })
            },
        );
        Ok(tool.with_annotations(self.annotations.clone()))
    }
}

fn native_parameters(schema: Value) -> Result<Value, String> {
    let Value::Object(mut root) = schema else {
        return Err("tool input schema is not an object".to_string());
    };
    if root.get("type").and_then(Value::as_str) != Some("object") {
        return Err("tool input schema does not describe an object".to_string());
    }
    if !matches!(root.get("properties"), Some(Value::Object(_))) {
        root.entry("properties")
            .or_insert_with(|| Value::Object(Map::new()));
    }
    Ok(Value::Object(root))
}

fn annotations_from_tags(tags: &[String]) -> ToolAnnotations {
    let has = |tag: &str| tags.iter().any(|candidate| candidate == tag);
    ToolAnnotations {
        title: None,
        read_only_hint: Some(has("readOnlyHint")),
        destructive_hint: Some(has("destructiveHint")),
        idempotent_hint: Some(has("idempotentHint")),
        open_world_hint: Some(true),
    }
}

pub fn execution_error(error: ComposioError) -> ToolExecutionError {
    match error {
        ComposioError::NoToken => ToolExecutionError::permission_denied(error.to_string()),
        ComposioError::Rejected { code, .. }
            if code.as_deref() == Some(ACCOUNT_NOT_FOUND_CODE) =>
        {
            ToolExecutionError::permission_denied(
                "This service is not connected. Ask the user to connect it or generate a connection link.",
            )
        }
        ComposioError::Rejected {
            status, message, ..
        } => match status {
            400 | 422 => ToolExecutionError::invalid_args(message),
            404 => ToolExecutionError::not_found(message),
            408 => ToolExecutionError::timeout(message),
            429 => ToolExecutionError::rate_limited(message),
            _ => ToolExecutionError::provider(message),
        },
        ComposioError::Transport(message) => ToolExecutionError::network(message),
        ComposioError::Malformed(message) => ToolExecutionError::provider(message),
    }
}
