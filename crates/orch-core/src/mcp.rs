use std::any::Any;
use std::collections::HashMap;
use std::sync::Arc;

use futures::future::join_all;
use http::{HeaderName, HeaderValue};
use rig::tool::DynamicTool;
use rig_rmcp::rmcp::model::{ClientCapabilities, ClientInfo, Implementation};
use rig_rmcp::rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rig_rmcp::rmcp::transport::StreamableHttpClientTransport;
use rig_rmcp::rmcp::ServiceExt;
use rig_rmcp::McpConnection;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct McpEndpoint {
    pub name: String,
    pub url: String,
    pub auth_header: Option<String>,
    pub custom_headers: HashMap<HeaderName, HeaderValue>,
}

async fn connect_endpoint(
    endpoint: McpEndpoint,
) -> AppResult<(Vec<DynamicTool>, Arc<dyn Any + Send + Sync>)> {
    let name = endpoint.name.clone();
    let mut config = StreamableHttpClientTransportConfig::with_uri(endpoint.url.as_str());
    if let Some(auth) = endpoint.auth_header {
        config = config.auth_header(auth);
    }
    if !endpoint.custom_headers.is_empty() {
        config = config.custom_headers(endpoint.custom_headers);
    }
    let transport = StreamableHttpClientTransport::from_config(config);
    let client_info = ClientInfo {
        capabilities: ClientCapabilities::default(),
        client_info: Implementation {
            name: "orch".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            ..Default::default()
        },
        ..Default::default()
    };
    let client = client_info
        .serve(transport)
        .await
        .map_err(|e| AppError::Connector(format!("MCP '{name}' connect failed: {e}")))?;
    let conn = McpConnection::new(client);
    let mcp_tools = conn
        .tools()
        .await
        .map_err(|e| AppError::Connector(format!("MCP '{name}' tools/list failed: {e}")))?;
    let mut tools = Vec::with_capacity(mcp_tools.len());
    for tool in mcp_tools {
        let converted = DynamicTool::try_from(tool)
            .map_err(|e| AppError::Connector(format!("MCP '{name}' invalid tool: {e}")))?;
        tools.push(converted);
    }
    Ok((tools, Arc::new(conn)))
}

pub async fn connect_mcp_endpoints(
    endpoints: Vec<McpEndpoint>,
) -> AppResult<(Vec<DynamicTool>, Vec<Arc<dyn Any + Send + Sync>>)> {
    if endpoints.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let results = join_all(endpoints.into_iter().map(connect_endpoint)).await;
    let mut tools = Vec::new();
    let mut handles = Vec::new();
    for res in results {
        let (ep_tools, conn) = res?;
        tools.extend(ep_tools);
        handles.push(conn);
    }
    Ok((tools, handles))
}
