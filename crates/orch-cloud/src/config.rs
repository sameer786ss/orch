use orch_protocol::{OrchError, OrchResult};

#[derive(Debug, Clone)]
pub struct CloudConfig {
    pub port: u16,
    pub vertex_project_id: String,
    pub database_url: String,
    pub nvidia_api_key: String,
    pub tavily_api_key: String,
    pub assembly_ai_api_key: String,
    pub e2b_api_key: String,
    pub e2b_template_id: String,
    pub composio_api_key: String,
    pub gemini_api_keys: Vec<String>,
    pub vapid_public_key: String,
    pub vapid_private_key: String,
    pub vapid_subject: String,
    pub action_token_secret: String,
    pub sentry_dsn: String,
    pub max_sandbox_leases_per_user: usize,
    pub max_sandbox_leases_total: usize,
}

fn required_env(name: &str) -> OrchResult<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| OrchError::internal(format!("Missing required environment variable: {name}")))
}

fn optional_usize(name: &str, fallback: usize) -> OrchResult<usize> {
    let Ok(raw) = std::env::var(name) else {
        return Ok(fallback);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(fallback);
    }
    let parsed = trimmed.parse::<usize>().map_err(|_| {
        OrchError::internal(format!(
            "Invalid positive integer for environment variable: {name}"
        ))
    })?;
    if parsed == 0 {
        return Err(OrchError::internal(format!(
            "Invalid positive integer for environment variable: {name}"
        )));
    }
    Ok(parsed)
}

fn optional_u16(name: &str, fallback: u16) -> OrchResult<u16> {
    let val = optional_usize(name, usize::from(fallback))?;
    u16::try_from(val).map_err(|_| {
        OrchError::internal(format!("Port out of u16 range for {name}"))
    })
}

fn parse_csv_list(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

pub fn load_cloud_config() -> OrchResult<CloudConfig> {
    let gemini_api_keys = parse_csv_list(&required_env("GEMINI_API_KEYS")?);
    if gemini_api_keys.is_empty() {
        return Err(OrchError::internal(
            "GEMINI_API_KEYS must contain at least one API key",
        ));
    }

    Ok(CloudConfig {
        port: optional_u16("PORT", 8080)?,
        vertex_project_id: required_env("VERTEX_PROJECT_ID")?,
        database_url: required_env("DATABASE_URL")?,
        nvidia_api_key: required_env("NVIDIA_API_KEY")?,
        tavily_api_key: required_env("TAVILY_API_KEY")?,
        assembly_ai_api_key: required_env("ASSEMBLYAI_API_KEY")?,
        e2b_api_key: required_env("E2B_API_KEY")?,
        e2b_template_id: "claude".to_string(),
        composio_api_key: required_env("COMPOSIO_API_KEY")?,
        gemini_api_keys,
        vapid_public_key: required_env("VAPID_PUBLIC_KEY")?,
        vapid_private_key: required_env("VAPID_PRIVATE_KEY")?,
        vapid_subject: "mailto:sameer@orch.live".to_string(),
        action_token_secret: required_env("ACTION_TOKEN_SECRET")?,
        sentry_dsn: required_env("SENTRY_DSN")?,
        max_sandbox_leases_per_user: optional_usize("MAX_SANDBOX_LEASES_PER_USER", 4)?,
        max_sandbox_leases_total: optional_usize("MAX_SANDBOX_LEASES_TOTAL", 32)?,
    })
}
