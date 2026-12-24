use std::fmt;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::constants::{CLOUD_WORKSPACE_PREFIX, LOCAL_DEFAULT_WORKSPACE};
use crate::errors::{OrchError, OrchResult};

/// Validated non-empty thread identifier.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(transparent)]
pub struct ThreadId(String);

impl ThreadId {
    pub fn parse(raw: impl Into<String>) -> OrchResult<Self> {
        let trimmed = raw.into().trim().to_string();
        if trimmed.is_empty() {
            return Err(OrchError::bad_request("threadId must not be empty"));
        }
        Ok(Self(trimmed))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ThreadId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl AsRef<str> for ThreadId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

/// Validated non-empty workspace URI (`cloud://...`, `local://...`, `file://...`, or absolute/relative path).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(transparent)]
pub struct WorkspaceUri(String);

impl WorkspaceUri {
    pub fn parse(raw: impl Into<String>) -> OrchResult<Self> {
        let trimmed = raw.into().trim().to_string();
        if trimmed.is_empty() {
            return Err(OrchError::bad_request("workspaceUri must not be empty"));
        }
        Ok(Self(trimmed))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn is_cloud(&self) -> bool {
        self.0.starts_with(CLOUD_WORKSPACE_PREFIX)
    }

    #[must_use]
    pub fn is_local_default(&self) -> bool {
        self.0 == LOCAL_DEFAULT_WORKSPACE
    }
}

impl fmt::Display for WorkspaceUri {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl AsRef<str> for WorkspaceUri {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

/// Validated E.164 phone number (`+[1-9]\d{7,14}`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(transparent)]
pub struct E164Phone(String);

impl E164Phone {
    pub fn parse(raw: &str) -> OrchResult<Self> {
        let trimmed = raw.trim();
        let Some(digits) = trimmed.strip_prefix('+') else {
            return Err(OrchError::forbidden(
                "Verified phone number is required",
                crate::constants::error_codes::PHONE_VERIFICATION_REQUIRED,
            ));
        };
        let len = digits.len();
        let mut chars = digits.chars();
        let first_ok = chars.next().is_some_and(|c| ('1'..='9').contains(&c));
        let rest_ok = chars.all(|c| c.is_ascii_digit());
        if !(8..=15).contains(&len) || !first_ok || !rest_ok {
            return Err(OrchError::forbidden(
                "Verified phone number is required",
                crate::constants::error_codes::PHONE_VERIFICATION_REQUIRED,
            ));
        }
        Ok(Self(trimmed.to_string()))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for E164Phone {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Relative workspace path guaranteed not to escape via `..` or absolute roots.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SafeRelPath(String);

impl SafeRelPath {
    pub fn parse(raw: &str) -> OrchResult<Self> {
        let trimmed = raw.trim().replace('\\', "/");
        if trimmed.is_empty() || trimmed == "." {
            return Ok(Self(".".to_string()));
        }
        let path = Path::new(&trimmed);
        if path.is_absolute() {
            return Err(OrchError::bad_request(format!(
                "Path escapes workspace root: {raw}"
            )));
        }
        let mut parts: Vec<&str> = Vec::new();
        for comp in path.components() {
            match comp {
                Component::CurDir => {}
                Component::Normal(seg) => {
                    let s = seg
                        .to_str()
                        .ok_or_else(|| OrchError::bad_request("Non-UTF-8 path segment"))?;
                    parts.push(s);
                }
                Component::ParentDir => {
                    if parts.pop().is_none() {
                        return Err(OrchError::bad_request(format!(
                            "Path escapes workspace root: {raw}"
                        )));
                    }
                }
                Component::RootDir | Component::Prefix(_) => {
                    return Err(OrchError::bad_request(format!(
                        "Path escapes workspace root: {raw}"
                    )));
                }
            }
        }
        if parts.is_empty() {
            Ok(Self(".".to_string()))
        } else {
            Ok(Self(parts.join("/")))
        }
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn to_path_buf(&self, root: &Path) -> PathBuf {
        if self.0 == "." {
            root.to_path_buf()
        } else {
            root.join(&self.0)
        }
    }
}

impl fmt::Display for SafeRelPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
