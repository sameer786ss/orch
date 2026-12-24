use std::fmt;
use std::path::{Component, Path, PathBuf};

use crate::constants::error_codes;
use crate::errors::{OrchError, OrchResult};

/// Validated E.164 phone number (`+[1-9]\d{7,14}`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct E164Phone(String);

impl E164Phone {
    pub fn parse(raw: &str) -> OrchResult<Self> {
        let trimmed = raw.trim();
        let valid = trimmed.strip_prefix('+').is_some_and(|digits| {
            (8..=15).contains(&digits.len())
                && digits.bytes().all(|b| b.is_ascii_digit())
                && !digits.starts_with('0')
        });
        if !valid {
            return Err(OrchError::forbidden(
                "Verified phone number is required",
                error_codes::PHONE_VERIFICATION_REQUIRED,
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

/// Workspace-relative path guaranteed not to escape the root via `..` or absolute components.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SafeRelPath(String);

impl SafeRelPath {
    /// Parses a path relative to `root`. Absolute paths are accepted only when they lie inside `root`.
    pub fn parse(root: &Path, raw: &str) -> OrchResult<Self> {
        let trimmed = raw.trim();
        let candidate = Path::new(trimmed);
        let relative = if candidate.is_absolute() {
            candidate
                .strip_prefix(root)
                .map_err(|_| escape_error(raw))?
                .to_string_lossy()
                .replace('\\', "/")
        } else {
            trimmed.replace('\\', "/")
        };

        let mut parts: Vec<String> = Vec::new();
        for comp in Path::new(&relative).components() {
            match comp {
                Component::CurDir => {}
                Component::Normal(seg) => {
                    let s = seg
                        .to_str()
                        .ok_or_else(|| OrchError::bad_request("Non-UTF-8 path segment"))?;
                    parts.push(s.to_string());
                }
                Component::ParentDir => {
                    if parts.pop().is_none() {
                        return Err(escape_error(raw));
                    }
                }
                Component::RootDir | Component::Prefix(_) => return Err(escape_error(raw)),
            }
        }
        Ok(Self(if parts.is_empty() {
            ".".to_string()
        } else {
            parts.join("/")
        }))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn is_root(&self) -> bool {
        self.0 == "."
    }

    #[must_use]
    pub fn to_path_buf(&self, root: &Path) -> PathBuf {
        if self.is_root() {
            root.to_path_buf()
        } else {
            root.join(&self.0)
        }
    }
}

fn escape_error(raw: &str) -> OrchError {
    OrchError::bad_request(format!("Path escapes workspace root: {raw}"))
}

impl fmt::Display for SafeRelPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
