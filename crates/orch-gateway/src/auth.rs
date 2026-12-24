use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use dashmap::DashSet;
use hmac::{Hmac, KeyInit, Mac};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, decode_header, encode};
use orch_protocol::{AuthExchangeResponseDto, AuthUserDto, E164Phone, OrchError, OrchResult, error_codes};
use orch_storage::{CloudStore, PhoneClaimResult, now_millis};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::sync::RwLock;

pub type HmacSha256 = Hmac<Sha256>;

pub const SESSION_COOKIE_NAME: &str = "__session";
pub const SESSION_COOKIE_DOMAIN: &str = ".orch.live";
pub const SESSION_COOKIE_MAX_AGE_SECS: i64 = 14 * 24 * 60 * 60;
const HANDOFF_TTL_MS: i64 = 5 * 60 * 1000;
const ACTION_TOKEN_TTL_MS: i64 = 12 * 60 * 60 * 1000;
const MAX_VERIFIED_CACHE: usize = 4096;
const IDENTITY_TOOLKIT_SCOPE: &str = "https://www.googleapis.com/auth/identitytoolkit";
const GOOGLE_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const CUSTOM_TOKEN_AUDIENCE: &str =
    "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
const FIREBASE_ID_CERT_URL: &str =
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const FIREBASE_SESSION_CERT_URL: &str =
    "https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys";

/// Derives an independent HMAC key for one purpose from the shared server secret.
pub fn derive_mac(secret: &str, purpose: &str) -> OrchResult<HmacSha256> {
    let mut root = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|e| OrchError::internal(format!("Invalid HMAC key: {e}")))?;
    root.update(purpose.as_bytes());
    HmacSha256::new_from_slice(&root.finalize().into_bytes())
        .map_err(|e| OrchError::internal(format!("Invalid HMAC key: {e}")))
}

/// HMAC of `message` under `key`, URL-safe base64 without padding.
#[must_use]
pub fn sign(key: &HmacSha256, message: &[u8]) -> String {
    let mut mac = key.clone();
    mac.update(message);
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

/// Constant-time check of a signature produced by [`sign`].
#[must_use]
pub fn verify(key: &HmacSha256, message: &[u8], signature_b64: &str) -> bool {
    let Ok(signature) = URL_SAFE_NO_PAD.decode(signature_b64) else {
        return false;
    };
    let mut mac = key.clone();
    mac.update(message);
    mac.verify_slice(&signature).is_ok()
}

pub fn random_token(bytes: usize) -> OrchResult<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf)
        .map_err(|e| OrchError::internal(format!("System randomness unavailable: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

/// Lowercase hex HMAC of `message` under `key`.
#[must_use]
pub fn mac_hex(key: &HmacSha256, message: &[u8]) -> String {
    let mut mac = key.clone();
    mac.update(message);
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoogleServiceAccount {
    pub client_email: String,
    pub private_key: String,
    #[serde(default)]
    pub token_uri: Option<String>,
}

impl GoogleServiceAccount {
    pub fn from_json(raw: &str) -> OrchResult<Self> {
        serde_json::from_str(raw)
            .map_err(|e| OrchError::internal(format!("Invalid service account JSON: {e}")))
    }
}

#[derive(Debug, Clone)]
pub struct GatewayAuthConfig {
    pub project_id: String,
    pub server_secret: String,
    pub service_account: GoogleServiceAccount,
}

struct CertCache {
    keys: HashMap<String, DecodingKey>,
    expires_at: Instant,
}

struct AccessToken {
    token: String,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct FirebaseClaims {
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
    firebase: Option<FirebaseDetails>,
}

#[derive(Debug, Deserialize)]
struct FirebaseDetails {
    #[serde(default)]
    sign_in_provider: Option<String>,
    #[serde(default)]
    identities: HashMap<String, Value>,
}

impl FirebaseClaims {
    fn has_google(&self) -> bool {
        self.firebase.as_ref().is_some_and(|fb| {
            fb.sign_in_provider.as_deref() == Some("google.com")
                || fb.identities.get("google.com").is_some_and(Value::is_array)
        })
    }
}

#[derive(Serialize)]
struct ServiceAccountAssertion<'a> {
    iss: &'a str,
    sub: &'a str,
    aud: &'a str,
    scope: &'a str,
    iat: u64,
    exp: u64,
}

#[derive(Serialize)]
struct CustomTokenClaims<'a> {
    iss: &'a str,
    sub: &'a str,
    aud: &'a str,
    iat: u64,
    exp: u64,
    uid: &'a str,
}

#[derive(Serialize, Deserialize)]
struct ActionTokenPayload {
    iid: String,
    uid: String,
    exp: i64,
}

struct AuthInner {
    project_id: String,
    store: CloudStore,
    http: reqwest::Client,
    service_account: GoogleServiceAccount,
    signing_key: EncodingKey,
    phone_key: HmacSha256,
    action_key: HmacSha256,
    id_certs: RwLock<Option<CertCache>>,
    session_certs: RwLock<Option<CertCache>>,
    access_tokens: RwLock<HashMap<String, AccessToken>>,
    verified: DashSet<String>,
}

/// Firebase authentication, phone uniqueness, desktop PKCE handoff and signed action tokens.
#[derive(Clone)]
pub struct CloudAuthService {
    inner: Arc<AuthInner>,
}

impl std::fmt::Debug for CloudAuthService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudAuthService")
            .field("project_id", &self.inner.project_id)
            .finish_non_exhaustive()
    }
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn cache_ttl(cache_control: Option<&str>) -> Duration {
    cache_control
        .into_iter()
        .flat_map(|h| h.split(','))
        .find_map(|part| part.trim().strip_prefix("max-age=")?.parse::<u64>().ok())
        .map_or(Duration::from_secs(3600), |secs| Duration::from_secs(secs.clamp(60, 86_400)))
}

/// Accepts `Bearer <token>` (any case) or a bare token.
#[must_use]
pub fn strip_bearer(raw: &str) -> &str {
    let trimmed = raw.trim();
    match trimmed.split_once(char::is_whitespace) {
        Some((scheme, token)) if scheme.eq_ignore_ascii_case("bearer") => token.trim(),
        _ => trimmed,
    }
}

impl CloudAuthService {
    pub fn new(config: GatewayAuthConfig, store: CloudStore) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build auth HTTP client: {e}")))?;
        let signing_key = EncodingKey::from_rsa_pem(config.service_account.private_key.as_bytes())
            .map_err(|e| OrchError::internal(format!("Invalid service account private key: {e}")))?;
        Ok(Self {
            inner: Arc::new(AuthInner {
                phone_key: derive_mac(&config.server_secret, "orch-phone-hash-v2")?,
                action_key: derive_mac(&config.server_secret, "orch-action-token-v2")?,
                project_id: config.project_id,
                store,
                http,
                service_account: config.service_account,
                signing_key,
                id_certs: RwLock::new(None),
                session_certs: RwLock::new(None),
                access_tokens: RwLock::new(HashMap::new()),
                verified: DashSet::new(),
            }),
        })
    }

    pub fn sign_action_token(&self, interaction_id: &str, user_id: &str) -> OrchResult<String> {
        let payload = serde_json::to_vec(&ActionTokenPayload {
            iid: interaction_id.to_string(),
            uid: user_id.to_string(),
            exp: now_millis() + ACTION_TOKEN_TTL_MS,
        })
        .map_err(|e| OrchError::internal(format!("Failed to encode action token: {e}")))?;
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload);
        let signature = sign(&self.inner.action_key, payload_b64.as_bytes());
        Ok(format!("{payload_b64}.{signature}"))
    }

    /// Returns the user id bound to a valid, unexpired token for this interaction.
    #[must_use]
    pub fn verify_action_token(&self, interaction_id: &str, token: &str) -> Option<String> {
        let (payload_b64, signature) = token.split_once('.')?;
        if !verify(&self.inner.action_key, payload_b64.as_bytes(), signature) {
            return None;
        }
        let payload: ActionTokenPayload =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload_b64).ok()?).ok()?;
        (payload.iid == interaction_id && now_millis() <= payload.exp).then_some(payload.uid)
    }

    async fn decoding_keys(&self, url: &str, cache: &RwLock<Option<CertCache>>) -> OrchResult<HashMap<String, DecodingKey>> {
        if let Some(entry) = cache.read().await.as_ref()
            && Instant::now() < entry.expires_at
        {
            return Ok(entry.keys.clone());
        }
        let resp = self
            .inner
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Failed to fetch Google signing keys: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Google signing keys HTTP {}",
                resp.status()
            )));
        }
        let ttl = cache_ttl(
            resp.headers()
                .get(reqwest::header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
        );
        let pems: HashMap<String, String> = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Google signing keys: {e}")))?;
        let keys = pems
            .into_iter()
            .map(|(kid, pem)| {
                DecodingKey::from_rsa_pem(pem.as_bytes())
                    .map(|key| (kid, key))
                    .map_err(|e| OrchError::upstream(format!("Invalid Google signing key: {e}")))
            })
            .collect::<OrchResult<HashMap<_, _>>>()?;
        *cache.write().await = Some(CertCache {
            keys: keys.clone(),
            expires_at: Instant::now() + ttl,
        });
        Ok(keys)
    }

    async fn decode_firebase_jwt(&self, token: &str, session_cookie: bool) -> OrchResult<FirebaseClaims> {
        let (url, cache, issuer) = if session_cookie {
            (
                FIREBASE_SESSION_CERT_URL,
                &self.inner.session_certs,
                format!("https://session.firebase.google.com/{}", self.inner.project_id),
            )
        } else {
            (
                FIREBASE_ID_CERT_URL,
                &self.inner.id_certs,
                format!("https://securetoken.google.com/{}", self.inner.project_id),
            )
        };
        let kid = decode_header(token)
            .map_err(|_| OrchError::unauthenticated("Invalid token header"))?
            .kid
            .ok_or_else(|| OrchError::unauthenticated("Token missing key id"))?;
        let keys = self.decoding_keys(url, cache).await?;
        let key = keys
            .get(&kid)
            .ok_or_else(|| OrchError::unauthenticated("Unknown signing key id"))?;
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&[&self.inner.project_id]);
        validation.set_issuer(&[&issuer]);
        let claims = decode::<FirebaseClaims>(token, key, &validation)
            .map_err(|_| OrchError::unauthenticated("Invalid or expired Firebase token"))?
            .claims;
        if claims.sub.is_empty() || claims.sub.len() > 128 {
            return Err(OrchError::unauthenticated("Invalid Firebase subject"));
        }
        Ok(claims)
    }

    pub async fn google_access_token(&self, scope: &str) -> OrchResult<String> {
        if let Some(entry) = self.inner.access_tokens.read().await.get(scope)
            && Instant::now() + Duration::from_secs(60) < entry.expires_at
        {
            return Ok(entry.token.clone());
        }
        let sa = &self.inner.service_account;
        let token_uri = sa.token_uri.as_deref().unwrap_or(GOOGLE_TOKEN_URI);
        let now = unix_secs();
        let assertion = encode(
            &Header::new(Algorithm::RS256),
            &ServiceAccountAssertion {
                iss: &sa.client_email,
                sub: &sa.client_email,
                aud: token_uri,
                scope,
                iat: now,
                exp: now + 3600,
            },
            &self.inner.signing_key,
        )
        .map_err(|e| OrchError::internal(format!("Failed to sign OAuth assertion: {e}")))?;
        let resp = self
            .inner
            .http
            .post(token_uri)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
                ("assertion", assertion.as_str()),
            ])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Google OAuth token request failed: {e}")))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!("Google OAuth token HTTP failure: {text}")));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Google OAuth response: {e}")))?;
        let token = body
            .get("access_token")
            .and_then(Value::as_str)
            .ok_or_else(|| OrchError::upstream("Missing access_token in Google OAuth response"))?
            .to_string();
        let expires_in = body.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
        self.inner.access_tokens.write().await.insert(
            scope.to_string(),
            AccessToken {
                token: token.clone(),
                expires_at: Instant::now() + Duration::from_secs(expires_in),
            },
        );
        Ok(token)
    }

    async fn ensure_phone_unique(&self, uid: &str, phone: &E164Phone) -> OrchResult<()> {
        let phone_hash = mac_hex(&self.inner.phone_key, phone.as_str().as_bytes());
        let cache_key = format!("{uid}:{phone_hash}");
        if self.inner.verified.contains(&cache_key) {
            return Ok(());
        }
        match self.inner.store.claim_verified_phone(&phone_hash, uid).await? {
            PhoneClaimResult::Claimed => {
                if self.inner.verified.len() >= MAX_VERIFIED_CACHE {
                    self.inner.verified.clear();
                }
                self.inner.verified.insert(cache_key);
                Ok(())
            }
            PhoneClaimResult::AlreadyClaimed => Err(OrchError::conflict_with_code(
                "This phone number is already linked to another Orch account.",
                error_codes::PHONE_ALREADY_USED,
            )),
        }
    }

    async fn finalize(&self, claims: FirebaseClaims) -> OrchResult<AuthUserDto> {
        if !claims.has_google() {
            return Err(OrchError::forbidden(
                "Google sign-in is required to access Orch",
                error_codes::GOOGLE_ACCOUNT_REQUIRED,
            ));
        }
        let phone = E164Phone::parse(claims.phone_number.as_deref().unwrap_or_default())?;
        self.ensure_phone_unique(&claims.sub, &phone).await?;
        Ok(AuthUserDto {
            id: claims.sub,
            email: claims.email,
            display_name: claims.name,
            photo_url: claims.picture,
            phone_number: Some(phone.as_str().to_string()),
        })
    }

    pub async fn verify_bearer_token(&self, raw: &str) -> OrchResult<AuthUserDto> {
        let token = strip_bearer(raw);
        if token.is_empty() {
            return Err(OrchError::unauthenticated("Missing Authorization Bearer token"));
        }
        let claims = self.decode_firebase_jwt(token, false).await?;
        self.finalize(claims).await
    }

    pub async fn verify_session_cookie(&self, cookie: &str) -> OrchResult<AuthUserDto> {
        let claims = self.decode_firebase_jwt(cookie.trim(), true).await?;
        self.finalize(claims).await
    }

    /// Exchanges an already verified ID token for a Firebase session cookie.
    pub async fn create_session_cookie(&self, raw_id_token: &str) -> OrchResult<String> {
        let access_token = self.google_access_token(IDENTITY_TOOLKIT_SCOPE).await?;
        let resp = self
            .inner
            .http
            .post(format!(
                "https://identitytoolkit.googleapis.com/v1/projects/{}:createSessionCookie",
                self.inner.project_id
            ))
            .bearer_auth(&access_token)
            .json(&json!({
                "idToken": strip_bearer(raw_id_token),
                "validDuration": SESSION_COOKIE_MAX_AGE_SECS
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Failed to create session cookie: {e}")))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!(
                "Firebase session cookie rejected: {text}"
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid session cookie response: {e}")))?;
        body.get("sessionCookie")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .ok_or_else(|| OrchError::upstream("Missing sessionCookie in Firebase response"))
    }

    /// Deletes the caller's Firebase account if it signed in with Google but never verified a phone.
    pub async fn abandon_unverified_account(&self, raw: &str) -> OrchResult<()> {
        let claims = self.decode_firebase_jwt(strip_bearer(raw), false).await?;
        let verified_phone = claims
            .phone_number
            .as_deref()
            .is_some_and(|p| E164Phone::parse(p).is_ok());
        if !claims.has_google() || verified_phone {
            return Ok(());
        }
        let access_token = self.google_access_token(IDENTITY_TOOLKIT_SCOPE).await?;
        let resp = self
            .inner
            .http
            .post(format!(
                "https://identitytoolkit.googleapis.com/v1/projects/{}/accounts:delete",
                self.inner.project_id
            ))
            .bearer_auth(&access_token)
            .json(&json!({ "localId": claims.sub }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Firebase account deletion failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Firebase account deletion HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn create_handoff_code(&self, user: &AuthUserDto, code_challenge: &str) -> OrchResult<String> {
        let valid_challenge = (43..=128).contains(&code_challenge.len())
            && code_challenge
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !valid_challenge {
            return Err(OrchError::bad_request("Invalid codeChallenge"));
        }
        let code = random_token(32)?;
        self.inner
            .store
            .create_auth_handoff(&code, code_challenge, &user.id, now_millis() + HANDOFF_TTL_MS)
            .await?;
        Ok(code)
    }

    pub async fn exchange_handoff_code(&self, code: &str, code_verifier: &str) -> OrchResult<AuthExchangeResponseDto> {
        if code.trim().is_empty() || !(43..=128).contains(&code_verifier.len()) {
            return Err(OrchError::bad_request("Invalid code or codeVerifier"));
        }
        let pending = self
            .inner
            .store
            .consume_auth_handoff(code)
            .await?
            .ok_or_else(|| OrchError::unauthenticated("Invalid or expired authorization code"))?;
        if now_millis() > pending.expires_at {
            return Err(OrchError::unauthenticated("Authorization code expired"));
        }
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.as_bytes()));
        if !bool::from(challenge.as_bytes().ct_eq(pending.code_challenge.as_bytes())) {
            return Err(OrchError::unauthenticated("Invalid PKCE code verifier"));
        }

        let access_token = self.google_access_token(IDENTITY_TOOLKIT_SCOPE).await?;
        let resp = self
            .inner
            .http
            .post(format!(
                "https://identitytoolkit.googleapis.com/v1/projects/{}/accounts:lookup",
                self.inner.project_id
            ))
            .bearer_auth(&access_token)
            .json(&json!({ "localId": [pending.firebase_uid] }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Firebase user lookup failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Firebase user lookup HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Firebase lookup response: {e}")))?;
        let record = body
            .pointer("/users/0")
            .and_then(Value::as_object)
            .ok_or_else(|| OrchError::unauthenticated("Firebase user not found"))?;
        let field = |name: &str| record.get(name).and_then(Value::as_str).map(ToOwned::to_owned);

        let has_google = record
            .get("providerUserInfo")
            .and_then(Value::as_array)
            .is_some_and(|providers| {
                providers
                    .iter()
                    .any(|p| p.get("providerId").and_then(Value::as_str) == Some("google.com"))
            });
        if !has_google {
            return Err(OrchError::forbidden(
                "Google sign-in is required to access Orch",
                error_codes::GOOGLE_ACCOUNT_REQUIRED,
            ));
        }
        let phone = E164Phone::parse(&field("phoneNumber").unwrap_or_default())?;
        self.ensure_phone_unique(&pending.firebase_uid, &phone).await?;

        let now = unix_secs();
        let sa = &self.inner.service_account;
        let custom_token = encode(
            &Header::new(Algorithm::RS256),
            &CustomTokenClaims {
                iss: &sa.client_email,
                sub: &sa.client_email,
                aud: CUSTOM_TOKEN_AUDIENCE,
                iat: now,
                exp: now + 3600,
                uid: &pending.firebase_uid,
            },
            &self.inner.signing_key,
        )
        .map_err(|e| OrchError::internal(format!("Failed to sign Firebase custom token: {e}")))?;

        Ok(AuthExchangeResponseDto {
            custom_token,
            user: AuthUserDto {
                id: pending.firebase_uid,
                email: field("email"),
                display_name: field("displayName"),
                photo_url: field("photoUrl"),
                phone_number: Some(phone.as_str().to_string()),
            },
        })
    }
}
