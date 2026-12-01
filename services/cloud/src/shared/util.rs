pub use orchharness::util::{looks_binary, now_ms, now_secs, safe_file_name, sha256_hex};

pub fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}
