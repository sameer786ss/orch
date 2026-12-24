use orch_exec::CloudE2bConfig;
use orch_gateway::{GatewayAuthConfig, GatewayProviderConfig, GoogleServiceAccount, PushServiceConfig};
use orch_protocol::{OrchError, OrchResult};

/// Shortest accepted `SERVER_SECRET`; every HMAC key is derived from it.
const MIN_SERVER_SECRET_LEN: usize = 32;
const E2B_TEMPLATE_ID: &str = "claude";
const VAPID_SUBJECT: &str = "mailto:sameer@orch.live";
pub const SENTRY_ENVIRONMENT: &str = "production";

#[derive(Debug, Clone)]
pub struct CloudConfig {
    pub port: u16,
    pub database_url: String,
    pub sentry_dsn: String,
    pub auth: GatewayAuthConfig,
    pub providers: GatewayProviderConfig,
    pub push: PushServiceConfig,
    pub e2b: CloudE2bConfig,
}

fn required(name: &str) -> OrchResult<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| OrchError::internal(format!("Missing required environment variable: {name}")))
}

fn optional_parsed<T: std::str::FromStr>(name: &str, default: T) -> OrchResult<T> {
    match std::env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse()
            .map_err(|_| OrchError::internal(format!("Invalid value for environment variable: {name}"))),
        _ => Ok(default),
    }
}

fn positive(name: &str, default: usize) -> OrchResult<usize> {
    let value = optional_parsed(name, default)?;
    if value == 0 {
        return Err(OrchError::internal(format!("{name} must be greater than zero")));
    }
    Ok(value)
}

pub fn load_cloud_config() -> OrchResult<CloudConfig> {
    let gemini_api_keys: Vec<String> = required("GEMINI_API_KEYS")?
        .split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    if gemini_api_keys.is_empty() {
        return Err(OrchError::internal("GEMINI_API_KEYS must contain at least one API key"));
    }
    let server_secret = required("SERVER_SECRET")?;
    if server_secret.len() < MIN_SERVER_SECRET_LEN {
        return Err(OrchError::internal(format!(
            "SERVER_SECRET must be at least {MIN_SERVER_SECRET_LEN} characters"
        )));
    }
    let project_id = required("VERTEX_PROJECT_ID")?;

    Ok(CloudConfig {
        port: optional_parsed("PORT", 8080)?,
        database_url: required("DATABASE_URL")?,
        sentry_dsn: required("SENTRY_DSN")?,
        auth: GatewayAuthConfig {
            project_id: project_id.clone(),
            server_secret: server_secret.clone(),
            service_account: GoogleServiceAccount::from_json(&required("FIREBASE_SERVICE_ACCOUNT_JSON")?)?,
        },
        providers: GatewayProviderConfig {
            nvidia_api_key: required("NVIDIA_API_KEY")?,
            gemini_api_keys,
            tavily_api_key: required("TAVILY_API_KEY")?,
            composio_api_key: required("COMPOSIO_API_KEY")?,
            assembly_ai_api_key: required("ASSEMBLYAI_API_KEY")?,
            server_secret,
        },
        push: PushServiceConfig {
            project_id,
            vapid_public_key: required("VAPID_PUBLIC_KEY")?,
            vapid_private_key: required("VAPID_PRIVATE_KEY")?,
            vapid_subject: VAPID_SUBJECT.to_string(),
        },
        e2b: CloudE2bConfig {
            api_key: required("E2B_API_KEY")?,
            template_id: E2B_TEMPLATE_ID.to_string(),
            max_leases_per_user: positive("MAX_SANDBOX_LEASES_PER_USER", 4)?,
            max_leases_total: positive("MAX_SANDBOX_LEASES_TOTAL", 32)?,
        },
    })
}
