use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::config;

pub const USER_AGENT: &str = concat!("Orch/", env!("CARGO_PKG_VERSION"));

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn now_secs() -> i64 {
    now_ms() / 1000
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn fast_hash_hex(input: &str) -> String {
    sha256_hex(input.as_bytes())
}

pub fn http_client() -> reqwest::Client {
    static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .expect("failed to build shared http client")
    });
    CLIENT.clone()
}

pub fn streaming_http_client() -> reqwest::Client {
    static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(15))
            .tcp_nodelay(true)
            .build()
            .expect("failed to build streaming http client")
    });
    CLIENT.clone()
}

pub struct NoRateLimitRetry;

impl reqwest_retry::RetryableStrategy for NoRateLimitRetry {
    fn handle(
        &self,
        res: &Result<reqwest::Response, reqwest_middleware::Error>,
    ) -> Option<reqwest_retry::Retryable> {
        match res {
            Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => {
                Some(reqwest_retry::Retryable::Fatal)
            }
            Ok(r) => reqwest_retry::default_on_request_success(r),
            Err(e) => reqwest_retry::default_on_request_failure(e),
        }
    }
}

pub fn retry_middleware() -> reqwest_retry::RetryTransientMiddleware<
    reqwest_retry::policies::ExponentialBackoff,
    NoRateLimitRetry,
> {
    let policy = reqwest_retry::policies::ExponentialBackoff::builder().build_with_max_retries(3);
    reqwest_retry::RetryTransientMiddleware::new_with_policy_and_strategy(policy, NoRateLimitRetry)
}

pub fn retry_http_client() -> reqwest_middleware::ClientWithMiddleware {
    static CLIENT: LazyLock<reqwest_middleware::ClientWithMiddleware> = LazyLock::new(|| {
        reqwest_middleware::ClientBuilder::new(http_client())
            .with(retry_middleware())
            .build()
    });
    CLIENT.clone()
}

pub fn basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
        .to_string()
}

pub fn safe_file_name(name: &str) -> String {
    let cleaned: String = basename(name)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    let stripped = cleaned.trim_start_matches('.');
    if stripped.is_empty() { "file".to_string() } else { stripped.to_string() }
}

pub fn lowercase_extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .map(str::to_lowercase)
        .unwrap_or_default()
}

pub fn lowercase_extension_str(name: &str) -> String {
    lowercase_extension(Path::new(name))
}

pub fn display_relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"))
}

pub fn truncate_chars(text: &str, max_chars: usize) -> &str {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => &text[..end],
        None => text,
    }
}

pub fn clip_middle(text: &str, max_chars: usize) -> String {
    let char_count = text.chars().count();
    if char_count <= max_chars {
        return text.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    let marker = "\n\n[... omitted ...]\n\n";
    let marker_chars = marker.chars().count();
    if max_chars <= marker_chars {
        return truncate_chars(text, max_chars).to_string();
    }
    let content_chars = max_chars - marker_chars;
    let head_chars = (max_chars.saturating_mul(7) / 10).min(content_chars);
    let tail_chars = content_chars - head_chars;
    let Some((head_end, _)) = text.char_indices().nth(head_chars) else {
        return text.to_string();
    };
    let tail_start = if tail_chars == 0 {
        text.len()
    } else {
        let Some((idx, _)) = text.char_indices().nth(char_count - tail_chars) else {
            return text.to_string();
        };
        idx
    };
    if head_end >= tail_start {
        return text.to_string();
    }
    format!("{}{}{}", &text[..head_end], marker, &text[tail_start..])
}

pub fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|&b| b == 0)
}

pub fn strip_prefix_ignore_ascii_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix).then(|| &text[prefix.len()..])
}

pub fn is_safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= config::SESSION_ID_MAX_LEN
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}
