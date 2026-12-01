use std::sync::Arc;

use axum::extract::State;
use axum::http::header::ACCEPT;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Redirect, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::cloud::store::{GithubAccountRecord, OAuthStateRecord};
use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::crypto;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiQuery};
use crate::shared::util::now_ms;
use crate::state::ServerState;

const GITHUB_API_VERSION: &str = "2022-11-28";
const GITHUB_SCOPES: &str = "repo read:user user:email";
const GITHUB_SERVICE: &str = "GitHub";

pub use orch_protocol::models::{
    GithubAccountDto, GithubConnectRequest, GithubRepoDto, GithubReposPageResponse, OkResponse,
    RedirectUrlResponse,
};

pub(crate) fn account_to_dto(record: &GithubAccountRecord) -> GithubAccountDto {
    GithubAccountDto {
        id: record.github_id.clone(),
        login: record.login.clone(),
        name: record.name.clone(),
        avatar_url: record.avatar_url.clone(),
        email: record.email.clone(),
        updated_at: record.updated_at,
    }
}

#[derive(Debug, Clone)]
pub struct DecryptedGithubAccount {
    pub record: GithubAccountRecord,
    pub token: String,
}

#[derive(Debug, Clone)]
pub struct VerifiedRepo {
    pub full_name: String,
    pub private: bool,
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReposQuery {
    query: Option<String>,
    cursor: Option<String>,
}

#[derive(Deserialize)]
struct OAuthTokenResponse {
    access_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
struct GithubApiUser {
    id: u64,
    login: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    avatar_url: String,
    #[serde(default)]
    email: Option<String>,
}

#[derive(Deserialize)]
struct GithubEmailEntry {
    email: String,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    verified: bool,
}

#[derive(Deserialize)]
struct GithubApiOwner {
    login: String,
}

#[derive(Deserialize)]
struct GithubApiRepo {
    id: u64,
    full_name: String,
    name: String,
    owner: GithubApiOwner,
    #[serde(default)]
    description: Option<String>,
    private: bool,
    html_url: String,
    #[serde(default)]
    updated_at: String,
}

fn handoff_redirect(state: &ServerState, params: &[(&str, &str)]) -> Response {
    let target = reqwest::Url::parse_with_params(&state.config.github.web_handoff_url, params)
        .expect("GITHUB_WEB_HANDOFF_URL validated at startup");
    Redirect::temporary(target.as_str()).into_response()
}

fn validate_platform(platform: &str) -> ApiResult<&'static str> {
    match platform.trim().to_ascii_lowercase().as_str() {
        "desktop" => Ok("desktop"),
        "mobile" => Ok("mobile"),
        "web" => Ok("web"),
        _ => Err(ApiError::bad_request("platform must be desktop, mobile, or web")),
    }
}

fn token_aad(user_id: &str, github_id: &str) -> String {
    format!("{user_id}\0{github_id}")
}

fn decrypt_account(
    state: &ServerState,
    record: GithubAccountRecord,
) -> ApiResult<DecryptedGithubAccount> {
    let token = crypto::open_token(
        &state.config.github.token_key,
        &token_aad(&record.user_id, &record.github_id),
        &record.token_ciphertext,
    )
    .map_err(|_| {
        ApiError::forbidden(format!(
            "GitHub authorization for @{} needs to be reconnected.",
            record.login
        ))
        .with_code("GITHUB_RECONNECT_REQUIRED")
    })?;
    Ok(DecryptedGithubAccount { record, token })
}

pub async fn require_account(
    state: &ServerState,
    user_id: &str,
) -> ApiResult<DecryptedGithubAccount> {
    let record = state
        .db
        .get_github_account(user_id)
        .await?
        .filter(|acc| acc.user_id == user_id)
        .ok_or_else(|| {
            ApiError::forbidden(
                "GitHub account is disconnected. Connect a GitHub account to continue.",
            )
            .with_code("GITHUB_RECONNECT_REQUIRED")
        })?;
    decrypt_account(state, record)
}

async fn github_get<T: for<'de> Deserialize<'de>>(
    state: &ServerState,
    token: &str,
    path: &str,
    query: &[(&str, &str)],
) -> ApiResult<T> {
    let resp = state
        .http
        .get(format!("{}{path}", config::GITHUB_API_BASE))
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", GITHUB_API_VERSION)
        .bearer_auth(token)
        .query(query)
        .send()
        .await
        .map_err(|e| ApiError::unreachable(GITHUB_SERVICE, e))?;
    let status = resp.status();
    if status == StatusCode::UNAUTHORIZED {
        return Err(
            ApiError::forbidden("GitHub session expired. Reconnect your GitHub account.")
                .with_code("GITHUB_RECONNECT_REQUIRED"),
        );
    }
    if status == StatusCode::NOT_FOUND {
        return Err(ApiError::not_found("GitHub repository was not found."));
    }
    if !status.is_success() {
        let detail = resp.text().await.unwrap_or_default();
        return Err(ApiError::upstream_failure(
            GITHUB_SERVICE,
            status.as_u16(),
            &detail,
        ));
    }
    resp.json()
        .await
        .map_err(|e| ApiError::unreachable(GITHUB_SERVICE, e))
}

async fn github_post<T: for<'de> Deserialize<'de>>(
    state: &ServerState,
    token: &str,
    path: &str,
    body: &Value,
) -> ApiResult<T> {
    let resp = state
        .http
        .post(format!("{}{path}", config::GITHUB_API_BASE))
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", GITHUB_API_VERSION)
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .map_err(|e| ApiError::unreachable(GITHUB_SERVICE, e))?;
    let status = resp.status();
    if status == StatusCode::UNAUTHORIZED {
        return Err(
            ApiError::forbidden("GitHub session expired. Reconnect your GitHub account.")
                .with_code("GITHUB_RECONNECT_REQUIRED"),
        );
    }
    if status == StatusCode::UNPROCESSABLE_ENTITY {
        let body_json: Value = resp.json().await.unwrap_or(Value::Null);
        let msg = body_json
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
            .or_else(|| body_json.get("message").and_then(Value::as_str))
            .unwrap_or("Could not create GitHub repository.");
        return Err(ApiError::bad_request(msg));
    }
    if !status.is_success() {
        let detail = resp.text().await.unwrap_or_default();
        return Err(ApiError::upstream_failure(
            GITHUB_SERVICE,
            status.as_u16(),
            &detail,
        ));
    }
    resp.json()
        .await
        .map_err(|e| ApiError::unreachable(GITHUB_SERVICE, e))
}

async fn exchange_code(state: &ServerState, code: &str) -> Result<String, String> {
    let resp = state
        .http
        .post(config::GITHUB_TOKEN_URL)
        .header(ACCEPT, "application/json")
        .form(&[
            ("client_id", state.config.github.client_id.as_str()),
            ("client_secret", state.config.github.client_secret.as_str()),
            ("code", code),
            ("redirect_uri", state.config.github.callback_url.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("Failed to reach GitHub: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err("GitHub token exchange failed.".to_string());
    }
    let parsed: OAuthTokenResponse = resp
        .json()
        .await
        .map_err(|_| "GitHub returned an invalid token response.".to_string())?;
    if let Some(err) = parsed.error {
        return Err(parsed
            .error_description
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(err));
    }
    parsed
        .access_token
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "GitHub did not return an access token.".to_string())
}

async fn fetch_user_profile(state: &ServerState, token: &str) -> Result<GithubApiUser, String> {
    let mut user: GithubApiUser = github_get(state, token, "/user", &[])
        .await
        .map_err(|e| e.message().to_string())?;
    if user.email.as_deref().is_none_or(|e| e.trim().is_empty()) {
        if let Ok(emails) =
            github_get::<Vec<GithubEmailEntry>>(state, token, "/user/emails", &[]).await
        {
            user.email = emails
                .iter()
                .find(|e| e.primary && e.verified)
                .or_else(|| emails.iter().find(|e| e.verified))
                .or_else(|| emails.first())
                .map(|e| e.email.clone());
        }
    }
    Ok(user)
}

#[utoipa::path(
    post,
    path = "/github/connect",
    request_body = GithubConnectRequest,
    responses((status = 200, body = RedirectUrlResponse))
)]
pub async fn connect(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<GithubConnectRequest>,
) -> ApiResult<Json<RedirectUrlResponse>> {
    let platform = validate_platform(&request.platform)?;
    let state_token = crypto::random_token_url_safe(32)?;
    let expires_at = now_ms() + config::OAUTH_STATE_TTL_SECS * 1000;
    state
        .db
        .put_oauth_state(&OAuthStateRecord {
            state: state_token.clone(),
            user_id: user.id,
            platform: platform.to_string(),
            expires_at,
        })
        .await?;
    let authorize_url = reqwest::Url::parse_with_params(
        config::GITHUB_AUTHORIZE_URL,
        &[
            ("client_id", state.config.github.client_id.as_str()),
            ("redirect_uri", state.config.github.callback_url.as_str()),
            ("scope", GITHUB_SCOPES),
            ("state", state_token.as_str()),
        ],
    )
    .map_err(|e| ApiError::internal(format!("failed to build GitHub OAuth URL: {e}")))?
    .to_string();
    Ok(Json(RedirectUrlResponse {
        redirect_url: authorize_url,
    }))
}

#[utoipa::path(
    get,
    path = "/github/callback",
    params(
        ("code" = Option<String>, Query, description = "OAuth code"),
        ("state" = Option<String>, Query, description = "OAuth state token"),
        ("error" = Option<String>, Query, description = "OAuth error"),
        ("error_description" = Option<String>, Query, description = "OAuth error description")
    ),
    responses((status = 303, description = "Redirect back to Orch client"))
)]
pub async fn callback(
    State(state): State<ServerState>,
    ApiQuery(query): ApiQuery<CallbackQuery>,
) -> Response {
    let Some(state_token) = query
        .state
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return handoff_redirect(
            &state,
            &[
                ("status", "failed"),
                (
                    "message",
                    "Missing authorization state. Start GitHub sign-in again from Orch.",
                ),
            ],
        );
    };

    let saved = match state.db.take_oauth_state(state_token).await {
        Ok(Some(record)) if record.expires_at >= now_ms() => record,
        _ => {
            return handoff_redirect(
                &state,
                &[
                    ("status", "failed"),
                    (
                        "message",
                        "This GitHub authorization link expired. Start it again from Orch.",
                    ),
                ],
            );
        }
    };
    let platform = saved.platform.as_str();

    if let Some(error) = query.error.as_deref().filter(|s| !s.trim().is_empty()) {
        let message = query
            .error_description
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(error);
        return handoff_redirect(
            &state,
            &[
                ("status", "failed"),
                ("platform", platform),
                ("message", message),
            ],
        );
    }

    let Some(code) = query
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return handoff_redirect(
            &state,
            &[
                ("status", "failed"),
                ("platform", platform),
                ("message", "GitHub did not return an authorization code."),
            ],
        );
    };

    let token = match exchange_code(&state, code).await {
        Ok(token) => token,
        Err(message) => {
            return handoff_redirect(
                &state,
                &[
                    ("status", "failed"),
                    ("platform", platform),
                    ("message", &message),
                ],
            );
        }
    };

    let gh_user = match fetch_user_profile(&state, &token).await {
        Ok(user) => user,
        Err(message) => {
            return handoff_redirect(
                &state,
                &[
                    ("status", "failed"),
                    ("platform", platform),
                    ("message", &message),
                ],
            );
        }
    };

    let github_id = gh_user.id.to_string();
    let ciphertext = match crypto::seal_token(
        &state.config.github.token_key,
        &token_aad(&saved.user_id, &github_id),
        &token,
    ) {
        Ok(ct) => ct,
        Err(message) => {
            return handoff_redirect(
                &state,
                &[
                    ("status", "failed"),
                    ("platform", platform),
                    ("message", &message),
                ],
            );
        }
    };

    let record = GithubAccountRecord {
        user_id: saved.user_id,
        github_id,
        login: gh_user.login.clone(),
        name: gh_user.name.unwrap_or_else(|| gh_user.login.clone()),
        avatar_url: gh_user.avatar_url,
        email: gh_user.email.unwrap_or_default(),
        token_ciphertext: ciphertext,
        updated_at: now_ms(),
    };

    if let Err(err) = state.db.upsert_github_account(&record).await {
        tracing::error!(%err, "failed to store GitHub account");
        return handoff_redirect(
            &state,
            &[
                ("status", "failed"),
                ("platform", platform),
                ("message", "Could not save your GitHub account."),
            ],
        );
    }

    state.github_repos_cache.invalidate(&record.user_id).await;
    state.user_events.emit_github_changed(&record.user_id);
    state.user_events.emit_projects_changed(&record.user_id);

    handoff_redirect(
        &state,
        &[
            ("status", "success"),
            ("platform", platform),
            ("login", &gh_user.login),
        ],
    )
}

pub async fn account_for_user(
    state: &ServerState,
    user_id: &str,
) -> ApiResult<Option<GithubAccountDto>> {
    let record = state.db.get_github_account(user_id).await?;
    Ok(record.as_ref().map(account_to_dto))
}

#[utoipa::path(
    get,
    path = "/github/account",
    responses((status = 200, body = Option<GithubAccountDto>))
)]
pub async fn get_account(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<Option<GithubAccountDto>>> {
    Ok(Json(account_for_user(&state, &user.id).await?))
}

#[utoipa::path(
    delete,
    path = "/github/account",
    responses((status = 200, body = OkResponse))
)]
pub async fn disconnect_account(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<OkResponse>> {
    let existing = state.db.get_github_account(&user.id).await?;
    if existing.is_none() {
        return Err(ApiError::not_found("GitHub account not found"));
    }
    state.db.delete_github_account(&user.id).await?;
    state.github_repos_cache.invalidate(&user.id).await;
    state
        .sandbox_manager
        .invalidate_github_account(&user.id)
        .await;
    state.user_events.emit_github_changed(&user.id);
    state.user_events.emit_projects_changed(&user.id);
    Ok(Json(OkResponse { ok: true }))
}

async fn fetch_account_repos(
    state: &ServerState,
    account: GithubAccountRecord,
) -> ApiResult<Vec<GithubRepoDto>> {
    let decrypted = decrypt_account(state, account)?;
    let mut all_repos = Vec::new();
    for page in 1..=5u32 {
        let page_str = page.to_string();
        let batch: Vec<GithubApiRepo> = github_get(
            state,
            &decrypted.token,
            "/user/repos",
            &[
                ("affiliation", "owner,collaborator,organization_member"),
                ("sort", "updated"),
                ("per_page", "100"),
                ("page", &page_str),
            ],
        )
        .await?;
        let count = batch.len();
        for repo in batch {
            all_repos.push(GithubRepoDto {
                id: repo.id.to_string(),
                full_name: repo.full_name,
                owner: repo.owner.login,
                name: repo.name,
                description: repo.description.unwrap_or_default(),
                private: repo.private,
                url: repo.html_url,
                updated_at: repo.updated_at,
                account_login: decrypted.record.login.clone(),
            });
        }
        if count < 100 {
            break;
        }
    }
    all_repos.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.full_name.cmp(&b.full_name))
    });
    Ok(all_repos)
}

async fn cached_account_repos(
    state: &ServerState,
    account: GithubAccountRecord,
) -> ApiResult<Arc<Vec<GithubRepoDto>>> {
    let key = account.user_id.clone();
    let state_bg = state.clone();
    state
        .github_repos_cache
        .try_get_with(key, async move {
            let repos = fetch_account_repos(&state_bg, account).await?;
            Ok::<_, ApiError>(Arc::new(repos))
        })
        .await
        .map_err(|err| {
            Arc::try_unwrap(err)
                .unwrap_or_else(|e| ApiError::upstream(e.status.as_u16(), e.message()))
        })
}

#[utoipa::path(
    get,
    path = "/github/repos",
    params(
        ("query" = Option<String>, Query, description = "Search query"),
        ("cursor" = Option<String>, Query, description = "Pagination offset cursor")
    ),
    responses((status = 200, body = GithubReposPageResponse))
)]
pub async fn list_repos(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiQuery(query): ApiQuery<ReposQuery>,
) -> ApiResult<Json<GithubReposPageResponse>> {
    let Some(account) = state.db.get_github_account(&user.id).await? else {
        return Ok(Json(GithubReposPageResponse::default()));
    };

    let needle = query
        .query
        .as_deref()
        .map(str::trim)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let offset = query
        .cursor
        .as_deref()
        .and_then(|c| c.parse::<usize>().ok())
        .unwrap_or(0);

    let all_repos = cached_account_repos(&state, account).await?;
    let filtered: Vec<&GithubRepoDto> = all_repos
        .iter()
        .filter(|repo| {
            needle.is_empty()
                || repo.full_name.to_ascii_lowercase().contains(&needle)
                || repo.description.to_ascii_lowercase().contains(&needle)
        })
        .collect();

    let page_size = config::GITHUB_REPOS_PAGE_SIZE;
    let slice_start = offset.min(filtered.len());
    let slice_end = (slice_start + page_size).min(filtered.len());
    let repos = filtered[slice_start..slice_end]
        .iter()
        .copied()
        .cloned()
        .collect();
    let next_cursor = (slice_end < filtered.len()).then(|| slice_end.to_string());

    Ok(Json(GithubReposPageResponse { repos, next_cursor }))
}

pub async fn verify_repo(
    state: &ServerState,
    user_id: &str,
    owner: &str,
    repo: &str,
) -> ApiResult<(DecryptedGithubAccount, VerifiedRepo)> {
    let account = require_account(state, user_id).await?;
    let api_repo: GithubApiRepo = github_get(
        state,
        &account.token,
        &format!("/repos/{owner}/{repo}"),
        &[],
    )
    .await?;
    let verified = VerifiedRepo {
        full_name: api_repo.full_name,
        private: api_repo.private,
    };
    Ok((account, verified))
}

pub async fn create_repo(
    state: &ServerState,
    user_id: &str,
    name: &str,
    description: Option<&str>,
    private: bool,
) -> ApiResult<(DecryptedGithubAccount, VerifiedRepo)> {
    let account = require_account(state, user_id).await?;
    let clean_name = name.trim();
    if clean_name.is_empty()
        || clean_name.len() > 100
        || clean_name == "."
        || clean_name == ".."
        || clean_name.ends_with(".git")
        || !clean_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(ApiError::bad_request(
            "Repository name may only contain letters, numbers, '.', '_', and '-'.",
        ));
    }
    let mut payload = json!({
        "name": clean_name,
        "private": private,
        "auto_init": true,
    });
    if let Some(desc) = description.map(str::trim).filter(|s| !s.is_empty()) {
        payload["description"] = Value::String(desc.to_string());
    }
    let api_repo: GithubApiRepo =
        github_post(state, &account.token, "/user/repos", &payload).await?;
    state.github_repos_cache.invalidate(user_id).await;
    let verified = VerifiedRepo {
        full_name: api_repo.full_name,
        private: api_repo.private,
    };
    Ok((account, verified))
}
