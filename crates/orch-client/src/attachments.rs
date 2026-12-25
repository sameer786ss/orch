use std::collections::HashSet;

use orch_protocol::{
    AttachmentModality, ClientLimitsDto, MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_SOURCE_BYTES,
    MAX_ATTACHMENT_TOTAL_BYTES, MAX_TEXT_FILE_BYTES, ModelModalitiesDto, basename_of_path,
    canonical_mime_essence, check_attachment_modality_for_model, classify_attachment_modality,
    resolve_file_mime,
};

use crate::models::{ClientAttachmentCandidate, ClientAttachmentValidation};

fn push_unique_error(errors: &mut Vec<String>, message: impl Into<String>) {
    let msg = message.into();
    if !errors.contains(&msg) {
        errors.push(msg);
    }
}

fn format_byte_limit(bytes: i64) -> String {
    if bytes >= 1024 * 1024 && bytes % (1024 * 1024) == 0 {
        format!("{}MB", bytes / (1024 * 1024))
    } else if bytes >= 1024 * 1024 {
        format!("{:.1}MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{}KB", (bytes / 1024).max(1))
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_classify_attachment_modality(
    name: &str,
    mime: Option<String>,
) -> Option<AttachmentModality> {
    let resolved = resolve_file_mime(name, mime.as_deref().filter(|s| !s.trim().is_empty()));
    classify_attachment_modality(name, &resolved)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn validate_attachments(
    existing_paths: Vec<String>,
    existing_total_bytes: i64,
    candidates: Vec<ClientAttachmentCandidate>,
    limits: ClientLimitsDto,
    modalities: ModelModalitiesDto,
) -> ClientAttachmentValidation {
    let max_count = if limits.max_attachment_count > 0 {
        limits.max_attachment_count as usize
    } else {
        MAX_ATTACHMENT_COUNT
    };
    let max_file = if limits.max_attachment_file_bytes > 0 {
        limits.max_attachment_file_bytes
    } else {
        MAX_ATTACHMENT_SOURCE_BYTES as i64
    };
    let max_text = if limits.max_text_attachment_bytes > 0 {
        limits.max_text_attachment_bytes
    } else {
        MAX_TEXT_FILE_BYTES as i64
    };
    let max_total = if limits.max_attachment_total_bytes > 0 {
        limits.max_attachment_total_bytes
    } else {
        MAX_ATTACHMENT_TOTAL_BYTES as i64
    };

    let mut seen: HashSet<String> = existing_paths.into_iter().collect();
    let mut current_count = seen.len();
    let mut accepted_ids = Vec::new();
    let mut rejected_ids = Vec::new();
    let mut errors = Vec::new();
    let mut total_bytes = existing_total_bytes.max(0);
    let mut total_rejected = false;
    let mut count_rejected = false;

    for item in candidates {
        let key = if item.path.is_empty() {
            item.name.clone()
        } else {
            item.path.clone()
        };
        if seen.contains(&key) {
            rejected_ids.push(item.id);
            continue;
        }
        let resolved = resolve_file_mime(
            &item.name,
            (!item.mime.trim().is_empty()).then_some(item.mime.as_str()),
        );
        let mime = canonical_mime_essence(&resolved);
        let modality = match check_attachment_modality_for_model(&item.name, &mime, modalities) {
            Ok(modality) => modality,
            Err(msg) => {
                push_unique_error(&mut errors, msg);
                rejected_ids.push(item.id);
                continue;
            }
        };
        let max_item_bytes = match modality {
            AttachmentModality::Text => max_text,
            _ => max_file,
        };
        if item.size_bytes > max_item_bytes {
            let label = if modality == AttachmentModality::Text {
                "Text files"
            } else {
                "Files"
            };
            push_unique_error(
                &mut errors,
                format!("{label} must be smaller than {}.", format_byte_limit(max_item_bytes)),
            );
            rejected_ids.push(item.id);
            continue;
        }
        if current_count >= max_count {
            count_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        let size = item.size_bytes.max(0);
        if total_bytes.saturating_add(size) > max_total {
            total_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        seen.insert(key);
        current_count += 1;
        total_bytes = total_bytes.saturating_add(size);
        accepted_ids.push(item.id);
    }

    if count_rejected {
        push_unique_error(&mut errors, format!("Maximum {max_count} attachments allowed."));
    }
    if total_rejected {
        push_unique_error(
            &mut errors,
            format!(
                "Total attachment size must stay under {}.",
                format_byte_limit(max_total)
            ),
        );
    }

    ClientAttachmentValidation {
        accepted_ids,
        rejected_ids,
        error_message: (!errors.is_empty()).then(|| errors.join(" ")),
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn normalize_attachment_name(path: &str, display_name: Option<String>) -> String {
    match display_name.map(|s| s.trim().to_string()) {
        Some(name) if !name.is_empty() => name,
        _ => {
            let base = basename_of_path(path);
            if base.is_empty() {
                "file".to_string()
            } else {
                base
            }
        }
    }
}
