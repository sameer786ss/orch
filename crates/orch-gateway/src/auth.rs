use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use chrono::{DateTime, SecondsFormat, Utc};
use dashmap::DashSet;
use hmac::{Hmac, Mac};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, decode_header, encode};
use orch_protocol::{
    AuthExchangeResponseDto, AuthUserDto, E164Phone, OrchError, OrchResult, error_codes,
};
use orch_storage::{PgStorage, PhoneClaimResult};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::sync::RwLock;

type HmacSha256 = Hmac<Sha256>;

pub const SESSION_COOKIE_NAME: &str = "__session";
pub const SESSION_COOKIE_DOMAIN: &str = ".orch.live";
pub const SESSION_COOKIE_MAX_AGE_SECS: i64 = 14 * 24 * 60 * 60;
const HANDOFF_TTL_SECS: i64 = 5 * 60;
const ACTION_TOKEN_TTL_SECS: i64 = 12 * 60 * 60;
const MAX_VERIFIED_UID_CACHE: usize = 4096;

const FIREBASE_ID_CERT_URL: &str =
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const FIREBASE_SESSION_CERT_URL: &str =
    "https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys";

#[derive(Debug, Clone)]
pub struct GatewayAuthConfig {
    pub vertex_project_id: String,
    pub action_token_secret: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoogleServiceAccount {
    pub client_email: String,
    pub private_key: String,
    #[serde(default)]
    pub token_uri: Option<String>,
}

impl GoogleServiceAccount {
    pub fn load_from_env() -> Option<Self> {
        if let Ok(raw) = std::env::var("FIREBASE_SERVICE_ACCOUNT_JSON") {
            let trimmed = raw.trim();
            if !trimmed.is_empty()
                && let Ok(sa) = serde_json::from_str::<Self>(trimmed)
            {
                return Some(sa);
            }
        }
        if let Ok(path) = std::env::var("GOOGLE_APPLICATION_CREDENTIALS") {
            let trimmed = path.trim();
            if !trimmed.is_empty()
                && let Ok(raw) = std::fs::read_to_string(trimmed)
                && let Ok(sa) = serde_json::from_str::<Self>(&raw)
            {
                return Some(sa);
            }
        }
        None
    }
}

#[derive(Debug, Clone)]
struct CertCacheEntry {
    certs: HashMap<String, String>,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
struct AccessTokenCacheEntry {
    token: String,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct FirebaseJwtClaims {
    sub: String,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    picture: Option<String>,
    #[serde(default)]
    phone_number: Option<String>,
    #[serde(default)]
    firebase: Option<FirebaseClaimDetails>,
}

#[derive(Debug, Deserialize)]
struct FirebaseClaimDetails {
    #[serde(default)]
    sign_in_provider: Option<String>,
    #[serde(default)]
    identities: Option<HashMap<String, Value>>,
}

#[derive(Debug, Serialize)]
struct ServiceAccountJwtClaims<'a> {
    iss: &'a str,
    sub: &'a str,
    aud: &'a str,
    scope: &'a str,
    iat: u64,
    exp: u64,
}

#[derive(Debug, Serialize)]
struct FirebaseCustomTokenClaims<'a> {
    iss: &'a str,
    sub: &'a str,
    aud: &'static str,
    iat: u64,
    exp: u64,
    uid: &'a str,
    claims: Value,
}

#[derive(Debug, Serialize, Deserialize)]
struct ActionTokenPayload {
    iid: String,
    uid: String,
    exp: i64,
}

pub type AuthErrorCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

#[derive(Clone)]
pub struct CloudAuthService {
    config: GatewayAuthConfig,
    storage: PgStorage,
    http: reqwest::Client,
    service_account: Option<GoogleServiceAccount>,
    id_certs: Arc<RwLock<Option<CertCacheEntry>>>,
    session_certs: Arc<RwLock<Option<CertCacheEntry>>>,
    access_tokens: Arc<RwLock<HashMap<String, AccessTokenCacheEntry>>>,
    verified_phone_cache: Arc<DashSet<String>>,
    on_error: Option<AuthErrorCallback>,
}

impl std::fmt::Debug for CloudAuthService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudAuthService")
            .field("project_id", &self.config.vertex_project_id)
            .finish_non_exhaustive()
    }
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn unix_millis() -> i64 {
    Utc::now().timestamp_millis()
}

fn parse_max_age(cache_control: Option<&str>) -> Duration {
    let default = Duration::from_secs(3600);
    let Some(header) = cache_control else {
        return default;
    };
    for part in header.split(',') {
        let trimmed = part.trim();
        if let Some(secs_str) = trimmed.strip_prefix("max-age=")
            && let Ok(secs) = secs_str.parse::<u64>()
        {
            return Duration::from_secs(secs.clamp(60, 86_400));
        }
    }
    default
}

impl CloudAuthService {
    pub fn new(
        config: GatewayAuthConfig,
        storage: PgStorage,
        on_error: Option<AuthErrorCallback>,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(16)
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build auth HTTP client: {e}")))?;

        Ok(Self {
            config,
            storage,
            http,
            service_account: GoogleServiceAccount::load_from_env(),
            id_certs: Arc::new(RwLock::new(None)),
            session_certs: Arc::new(RwLock::new(None)),
            access_tokens: Arc::new(RwLock::new(HashMap::new())),
            verified_phone_cache: Arc::new(DashSet::new()),
            on_error,
        })
    }

    fn report_err(&self, msg: &str, ctx: &str) {
        if let Some(cb) = &self.on_error {
            cb(msg, ctx);
        }
    }

    fn hash_phone(&self, phone_e164: &str) -> String {
        let Ok(mut mac) = HmacSha256::new_from_slice(self.config.action_token_secret.as_bytes())
        else {
            return String::new();
        };
        mac.update(
            format!(
                "orch-phone-v1:{}:{phone_e164}",
                self.config.vertex_project_id
            )
            .as_bytes(),
        );
        hex_encode(&mac.finalize().into_bytes())
    }

    fn cache_verified_phone(&self, cache_key: String) {
        if self.verified_phone_cache.len() >= MAX_VERIFIED_UID_CACHE
            && let Some(first) = self
                .verified_phone_cache
                .iter()
                .next()
                .map(|r| r.key().clone())
        {
            self.verified_phone_cache.remove(&first);
        }
        self.verified_phone_cache.insert(cache_key);
    }

    #[must_use]
    pub fn sign_interaction_action_token(&self, interaction_id: &str, user_id: &str) -> String {
        let exp = unix_millis() + ACTION_TOKEN_TTL_SECS * 1000;
        let payload_json = serde_json::to_vec(&ActionTokenPayload {
            iid: interaction_id.to_string(),
            uid: user_id.to_string(),
            exp,
        })
        .unwrap_or_default();
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json);
        let Ok(mut mac) = HmacSha256::new_from_slice(self.config.action_token_secret.as_bytes())
        else {
            return String::new();
        };
        mac.update(payload_b64.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{payload_b64}.{sig_b64}")
    }

    #[must_use]
    pub fn verify_interaction_action_token(
        &self,
        interaction_id: &str,
        token: &str,
    ) -> Option<AuthUserDto> {
        let (payload_b64, sig_b64) = token.split_once('.')?;
        if sig_b64.contains('.') {
            return None;
        }
        let mut mac =
            HmacSha256::new_from_slice(self.config.action_token_secret.as_bytes()).ok()?;
        mac.update(payload_b64.as_bytes());
        let expected_sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        if sig_b64.len() != expected_sig.len()
            || !bool::from(sig_b64.as_bytes().ct_eq(expected_sig.as_bytes()))
        {
            return None;
        }
        let decoded = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
        let parsed: ActionTokenPayload = serde_json::from_slice(&decoded).ok()?;
        if parsed.iid != interaction_id || unix_millis() > parsed.exp {
            return None;
        }
        Some(AuthUserDto {
            id: parsed.uid,
            email: None,
            display_name: None,
            photo_url: None,
            phone_number: None,
        })
    }

    async fn fetch_certs(
        &self,
        url: &str,
        cache: &RwLock<Option<CertCacheEntry>>,
    ) -> OrchResult<HashMap<String, String>> {
        if let Some(entry) = cache.read().await.as_ref()
            && Instant::now() < entry.expires_at
        {
            return Ok(entry.certs.clone());
        }

        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| OrchError::unauthenticated(format!("Failed to fetch Google certs: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::unauthenticated("Failed to fetch Google certs"));
        }
        let ttl = parse_max_age(
            resp.headers()
                .get(reqwest::header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
        );
        let certs: HashMap<String, String> = resp
            .json()
            .await
            .map_err(|_| OrchError::unauthenticated("Invalid Google cert response"))?;

        let mut guard = cache.write().await;
        *guard = Some(CertCacheEntry {
            certs: certs.clone(),
            expires_at: Instant::now() + ttl,
        });
        Ok(certs)
    }

    async fn decode_firebase_jwt(
        &self,
        token: &str,
        cert_url: &str,
        cache: &RwLock<Option<CertCacheEntry>>,
        expected_issuer: &str,
    ) -> OrchResult<FirebaseJwtClaims> {
        let header = decode_header(token)
            .map_err(|_| OrchError::unauthenticated("Invalid token header"))?;
        let kid = header
            .kid
            .ok_or_else(|| OrchError::unauthenticated("Token missing key id"))?;

        let certs = self.fetch_certs(cert_url, cache).await?;
        let pem = certs
            .get(&kid)
            .ok_or_else(|| OrchError::unauthenticated("Unknown signing key id"))?;
        let decoding_key = DecodingKey::from_rsa_pem(pem.as_bytes())
            .map_err(|_| OrchError::unauthenticated("Invalid signing certificate"))?;

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&[&self.config.vertex_project_id]);
        validation.set_issuer(&[expected_issuer]);
        validation.validate_exp = true;

        let token_data = decode::<FirebaseJwtClaims>(token, &decoding_key, &validation)
            .map_err(|_| OrchError::unauthenticated("Invalid or expired Firebase token"))?;
        Ok(token_data.claims)
    }

    pub async fn get_google_access_token(&self, scope: &str) -> OrchResult<String> {
        if let Some(entry) = self.access_tokens.read().await.get(scope)
            && Instant::now() + Duration::from_secs(60) < entry.expires_at
        {
            return Ok(entry.token.clone());
        }

        let (token, expires_in) = if let Some(sa) = &self.service_account {
            let token_uri = sa
                .token_uri
                .as_deref()
                .unwrap_or("https://oauth2.googleapis.com/token");
            let now = unix_secs();
            let claims = ServiceAccountJwtClaims {
                iss: &sa.client_email,
                sub: &sa.client_email,
                aud: token_uri,
                scope,
                iat: now,
                exp: now + 3600,
            };
            let key = EncodingKey::from_rsa_pem(sa.private_key.as_bytes()).map_err(|e| {
                OrchError::internal(format!("Invalid service account private key: {e}"))
            })?;
            let assertion = encode(&Header::new(Algorithm::RS256), &claims, &key)
                .map_err(|e| OrchError::internal(format!("Failed to sign OAuth JWT: {e}")))?;

            let resp = self
                .http
                .post(token_uri)
                .form(&[
                    ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
                    ("assertion", assertion.as_str()),
                ])
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Google OAuth token error: {e}")))?;
            if !resp.status().is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(OrchError::upstream(format!(
                    "Google OAuth token HTTP failure: {text}"
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| OrchError::upstream(format!("Invalid Google OAuth response: {e}")))?;
            let tok = body
                .get("access_token")
                .and_then(Value::as_str)
                .ok_or_else(|| OrchError::upstream("Missing access_token in Google OAuth response"))?
                .to_string();
            let exp_secs = body
                .get("expires_in")
                .and_then(Value::as_u64)
                .unwrap_or(3600);
            (tok, exp_secs)
        } else {
            // GCE / Cloud VM metadata server fallback when running with attached service account
            let resp = self
                .http
                .get("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token")
                .header("Metadata-Flavor", "Google")
                .send()
                .await
                .map_err(|_| {
                    OrchError::internal(
                        "Missing service account credentials (set GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON)",
                    )
                })?;
            if !resp.status().is_success() {
                return Err(OrchError::internal(
                    "Unable to acquire Google access token from metadata server",
                ));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| OrchError::upstream(format!("Invalid metadata token JSON: {e}")))?;
            let tok = body
                .get("access_token")
                .and_then(Value::as_str)
                .ok_or_else(|| OrchError::upstream("Missing metadata access_token"))?
                .to_string();
            let exp_secs = body
                .get("expires_in")
                .and_then(Value::as_u64)
                .unwrap_or(3000);
            (tok, exp_secs)
        };

        let mut guard = self.access_tokens.write().await;
        guard.insert(
            scope.to_string(),
            AccessTokenCacheEntry {
                token: token.clone(),
                expires_at: Instant::now() + Duration::from_secs(expires_in),
            },
        );
        Ok(token)
    }

    fn assert_google_and_phone(claims: &FirebaseJwtClaims) -> OrchResult<E164Phone> {
        let has_google = claims.firebase.as_ref().is_some_and(|fb| {
            fb.sign_in_provider.as_deref() == Some("google.com")
                || fb
                    .identities
                    .as_ref()
                    .and_then(|m| m.get("google.com"))
                    .is_some_and(Value::is_array)
        });
        if !has_google {
            return Err(OrchError::forbidden(
                "Google sign-in is required to access Orch",
                error_codes::GOOGLE_ACCOUNT_REQUIRED,
            ));
        }
        let raw_phone = claims.phone_number.as_deref().unwrap_or("");
        E164Phone::parse(raw_phone)
    }

    async fn ensure_phone_uniqueness(&self, uid: &str, phone: &E164Phone) -> OrchResult<()> {
        let phone_hash = self.hash_phone(phone.as_str());
        let cache_key = format!("{uid}:{phone_hash}");
        if self.verified_phone_cache.contains(&cache_key) {
            return Ok(());
        }
        match self.storage.claim_verified_user_phone(&phone_hash, uid).await? {
            PhoneClaimResult::Claimed => {
                self.cache_verified_phone(cache_key);
                Ok(())
            }
            PhoneClaimResult::AlreadyClaimedBy(_) => Err(OrchError::conflict_with_code(
                "This phone number is already linked to another Orch account.",
                error_codes::PHONE_ALREADY_USED,
            )),
        }
    }

    async fn finalize_decoded(&self, claims: FirebaseJwtClaims) -> OrchResult<AuthUserDto> {
        let phone = Self::assert_google_and_phone(&claims)?;
        self.ensure_phone_uniqueness(&claims.sub, &phone).await?;
        Ok(AuthUserDto {
            id: claims.sub,
            email: claims.email,
            display_name: claims.name,
            photo_url: claims.picture,
            phone_number: Some(phone.as_str().to_string()),
        })
    }

    pub async fn verify_bearer_token(&self, raw_header_or_token: &str) -> OrchResult<AuthUserDto> {
        let raw = strip_bearer(raw_header_or_token);
        if raw.is_empty() {
            return Err(OrchError::unauthenticated(
                "Missing Authorization Bearer token",
            ));
        }
        let issuer = format!("https://securetoken.google.com/{}", self.config.vertex_project_id);
        let claims = self
            .decode_firebase_jwt(raw, FIREBASE_ID_CERT_URL, &self.id_certs, &issuer)
            .await?;
        self.finalize_decoded(claims).await
    }

    pub async fn authenticate_cookie_value(
        &self,
        session_cookie: Option<&str>,
    ) -> OrchResult<AuthUserDto> {
        let cookie = session_cookie
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| OrchError::unauthenticated("Authentication required"))?;
        let issuer = format!(
            "https://session.firebase.google.com/{}",
            self.config.vertex_project_id
        );
        let claims = self
            .decode_firebase_jwt(
                cookie,
                FIREBASE_SESSION_CERT_URL,
                &self.session_certs,
                &issuer,
            )
            .await?;
        self.finalize_decoded(claims).await
    }

    async fn set_custom_claims(&self, uid: &str) {
        let Ok(token) = self
            .get_google_access_token("https://www.googleapis.com/auth/identitytoolkit")
            .await
        else {
            return;
        };
        let url = format!(
            "https://identitytoolkit.googleapis.com/v1/projects/{}/accounts:update",
            self.config.vertex_project_id
        );
        let res = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&json!({
                "localId": uid,
                "customAttributes": "{\"orch_verified\":true}"
            }))
            .send()
            .await;
        if let Err(err) = res {
            self.report_err(&err.to_string(), "setCustomUserClaims");
        }
    }

    pub async fn create_web_session_cookie(
        &self,
        raw_bearer_header: &str,
    ) -> OrchResult<(String, i64, AuthUserDto)> {
        let raw_id_token = strip_bearer(raw_bearer_header);
        if raw_id_token.is_empty() {
            return Err(OrchError::unauthenticated(
                "Missing Authorization Bearer token",
            ));
        }
        let user = self.verify_bearer_token(raw_id_token).await?;
        self.set_custom_claims(&user.id).await;

        let access_token = self
            .get_google_access_token("https://www.googleapis.com/auth/identitytoolkit")
            .await?;
        let url = format!(
            "https://identitytoolkit.googleapis.com/v1/projects/{}:createSessionCookie",
            self.config.vertex_project_id
        );
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&access_token)
            .json(&json!({
                "idToken": raw_id_token,
                "validDuration": SESSION_COOKIE_MAX_AGE_SECS
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Failed to create session cookie: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::unauthenticated(
                "Failed to create Firebase session cookie",
            ));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid session cookie response: {e}")))?;
        let cookie_value = body
            .get("sessionCookie")
            .and_then(Value::as_str)
            .ok_or_else(|| OrchError::upstream("Missing sessionCookie in Firebase response"))?
            .to_string();

        Ok((cookie_value, SESSION_COOKIE_MAX_AGE_SECS, user))
    }

    pub async fn abandon_unverified_account(&self, raw_header_or_token: &str) {
        let raw = strip_bearer(raw_header_or_token);
        if raw.is_empty() {
            return;
        }
        let issuer = format!("https://securetoken.google.com/{}", self.config.vertex_project_id);
        let Ok(claims) = self
            .decode_firebase_jwt(raw, FIREBASE_ID_CERT_URL, &self.id_certs, &issuer)
            .await
        else {
            return;
        };
        let has_google = claims.firebase.as_ref().is_some_and(|fb| {
            fb.sign_in_provider.as_deref() == Some("google.com")
                || fb
                    .identities
                    .as_ref()
                    .and_then(|m| m.get("google.com"))
                    .is_some_and(Value::is_array)
        });
        if !has_google {
            return;
        }
        let has_phone = claims
            .phone_number
            .as_deref()
            .is_some_and(|p| E164Phone::parse(p).is_ok());
        if has_phone {
            return;
        }
        if let Ok(token) = self
            .get_google_access_token("https://www.googleapis.com/auth/identitytoolkit")
            .await
        {
            let url = format!(
                "https://identitytoolkit.googleapis.com/v1/projects/{}/accounts:delete",
                self.config.vertex_project_id
            );
            if let Err(err) = self
                .http
                .post(&url)
                .bearer_auth(&token)
                .json(&json!({ "localId": claims.sub }))
                .send()
                .await
            {
                self.report_err(&err.to_string(), "abandonUnverifiedAccount");
            }
        }
    }

    pub async fn create_handoff_code(
        &self,
        user: &AuthUserDto,
        code_challenge: &str,
    ) -> OrchResult<String> {
        if !(43..=128).contains(&code_challenge.len()) {
            return Err(OrchError::bad_request("Invalid codeChallenge length"));
        }
        self.set_custom_claims(&user.id).await;

        let now = Utc::now();
        let now_str = now.to_rfc3339_opts(SecondsFormat::Millis, true);
        let expires_str = (now + chrono::Duration::seconds(HANDOFF_TTL_SECS))
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        self.storage.cleanup_expired_handoffs(&now_str).await?;

        let mut bytes = [0u8; 24];
        rand::rng().fill_bytes(&mut bytes);
        let code = URL_SAFE_NO_PAD.encode(bytes);

        self.storage
            .create_auth_handoff(&code, code_challenge, &user.id, &expires_str, &now_str)
            .await?;
        Ok(code)
    }

    pub async fn exchange_handoff_code(
        &self,
        code: &str,
        code_verifier: &str,
    ) -> OrchResult<AuthExchangeResponseDto> {
        if code.trim().is_empty() || !(43..=128).contains(&code_verifier.len()) {
            return Err(OrchError::bad_request("Invalid code or codeVerifier"));
        }
        let pending = self
            .storage
            .consume_auth_handoff(code)
            .await?
            .ok_or_else(|| {
                OrchError::unauthenticated("Invalid or expired authorization code")
            })?;

        let exp = DateTime::parse_from_rfc3339(&pending.expires_at)
            .map(|dt| dt.with_timezone(&Utc))
            .map_err(|_| OrchError::unauthenticated("Authorization code expired"))?;
        if Utc::now() > exp {
            return Err(OrchError::unauthenticated("Authorization code expired"));
        }

        let digest = Sha256::digest(code_verifier.as_bytes());
        let actual_challenge = URL_SAFE_NO_PAD.encode(digest);
        if actual_challenge.len() != pending.code_challenge.len()
            || !bool::from(
                actual_challenge
                    .as_bytes()
                    .ct_eq(pending.code_challenge.as_bytes()),
            )
        {
            return Err(OrchError::unauthenticated("Invalid PKCE code verifier"));
        }

        let access_token = self
            .get_google_access_token("https://www.googleapis.com/auth/identitytoolkit")
            .await?;
        let lookup_url = format!(
            "https://identitytoolkit.googleapis.com/v1/projects/{}/accounts:lookup",
            self.config.vertex_project_id
        );
        let resp = self
            .http
            .post(&lookup_url)
            .bearer_auth(&access_token)
            .json(&json!({ "localId": [pending.firebase_uid] }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Firebase user lookup failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::unauthenticated("Firebase user not found"));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Firebase lookup JSON: {e}")))?;
        let record = body
            .pointer("/users/0")
            .and_then(Value::as_object)
            .ok_or_else(|| OrchError::unauthenticated("Firebase user not found"))?;

        let uid = record
            .get("localId")
            .and_then(Value::as_str)
            .unwrap_or(&pending.firebase_uid)
            .to_string();
        let has_google = record
            .get("providerUserInfo")
            .and_then(Value::as_array)
            .is_some_and(|arr| {
                arr.iter()
                    .any(|p| p.get("providerId").and_then(Value::as_str) == Some("google.com"))
            });
        if !has_google {
            return Err(OrchError::forbidden(
                "Google sign-in is required to access Orch",
                error_codes::GOOGLE_ACCOUNT_REQUIRED,
            ));
        }
        let raw_phone = record
            .get("phoneNumber")
            .and_then(Value::as_str)
            .unwrap_or("");
        let phone = E164Phone::parse(raw_phone)?;
        self.ensure_phone_uniqueness(&uid, &phone).await?;

        let custom_token = self.create_custom_token(&uid)?;
        Ok(AuthExchangeResponseDto {
            custom_token,
            user: AuthUserDto {
                id: uid,
                email: record
                    .get("email")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                display_name: record
                    .get("displayName")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                photo_url: record
                    .get("photoUrl")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                phone_number: Some(phone.as_str().to_string()),
            },
        })
    }

    fn create_custom_token(&self, uid: &str) -> OrchResult<String> {
        let sa = self.service_account.as_ref().ok_or_else(|| {
            OrchError::internal(
                "Service account private key is required to mint Firebase custom tokens",
            )
        })?;
        let now = unix_secs();
        let claims = FirebaseCustomTokenClaims {
            iss: &sa.client_email,
            sub: &sa.client_email,
            aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
            iat: now,
            exp: now + 3600,
            uid,
            claims: json!({ "orch_verified": true }),
        };
        let key = EncodingKey::from_rsa_pem(sa.private_key.as_bytes()).map_err(|e| {
            OrchError::internal(format!("Invalid service account private key: {e}"))
        })?;
        encode(&Header::new(Algorithm::RS256), &claims, &key)
            .map_err(|e| OrchError::internal(format!("Failed to sign Firebase custom token: {e}")))
    }
}

fn strip_bearer(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.len() >= 7 && trimmed[..6].eq_ignore_ascii_case("bearer") {
        let rest = &trimmed[6..];
        if rest.starts_with(char::is_whitespace) {
            return rest.trim();
        }
    }
    trimmed
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[allow(dead_code)]
fn _keep_base64_used(_: &str) {
    let _ = BASE64.encode(b"");
}
