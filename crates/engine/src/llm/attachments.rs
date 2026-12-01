use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;

use base64::Engine as _;
use futures::future::join_all;
use rig::completion::Message;
use rig::message::{ImageDetail, UserContent};

use crate::config;
use crate::events::{ChatEvent, HistoryUserPart};
use crate::persistence::AttachmentRef;
use crate::tools::window_lines;
use crate::traits::WorkspaceRuntime;
use crate::util::sha256_hex;

const MAX_MENTION_COUNT: usize = 24;
const MAX_TOTAL_ATTACHMENT_COUNT: usize = 32;

fn parse_line_range(lr: &str) -> (Option<usize>, Option<usize>) {
    let s = lr.trim_start_matches("#L");
    match s.split_once('-') {
        Some((a, b)) => (a.parse().ok(), b.parse().ok()),
        None => (s.parse().ok(), None),
    }
}

fn mention_regex() -> &'static regex::Regex {
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?:^|[\s(])(?:@\[(?P<bracket>[^\]]+)\](?:(?P<brange>#L\d+(?:-\d+)?))?|@(?P<plain>[^\s@,;:!?#)]+)(?:(?P<prange>#L\d+(?:-\d+)?))?)")
            .expect("mention regex is valid")
    });
    &RE
}

pub async fn collect_mentioned_paths(ops: &dyn WorkspaceRuntime, prompt: &str) -> Vec<(String, Option<String>)> {
    let raw_candidates = mention_regex().captures_iter(prompt).filter_map(|cap| {
        let (candidate, line_range) = if let Some(b) = cap.name("bracket") {
            (b.as_str().trim(), cap.name("brange").map(|r| r.as_str().to_string()))
        } else if let Some(p) = cap.name("plain") {
            (
                p.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']),
                cap.name("prange").map(|r| r.as_str().to_string()),
            )
        } else {
            return None;
        };
        (!candidate.is_empty()).then(|| (candidate.to_string(), line_range))
    });

    let mut resolved_order = Vec::new();
    let mut seen_pairs = HashSet::new();
    let mut unique_paths = Vec::new();
    let mut seen_paths = HashSet::new();

    for (candidate, line_range) in raw_candidates {
        if let Ok(resolved) = ops.resolve_in_workspace(&candidate)
            && seen_pairs.insert((resolved.clone(), line_range.clone()))
        {
            resolved_order.push((resolved.clone(), line_range));
            if seen_paths.insert(resolved.clone()) {
                unique_paths.push(resolved);
            }
        }
        if resolved_order.len() >= MAX_MENTION_COUNT {
            break;
        }
    }

    let valid_paths: HashSet<String> = join_all(unique_paths.into_iter().map(|path| async move {
        ops.stat(&path).await.ok().filter(|s| s.is_file).map(|_| path)
    }))
    .await
    .into_iter()
    .flatten()
    .collect();

    resolved_order.into_iter().filter(|(path, _)| valid_paths.contains(path)).collect()
}

pub struct BuiltUserMessage {
    pub message: Message,
    pub history_event: ChatEvent,
    pub notes: Vec<String>,
}

enum DecodedAttachment {
    ModelText(String),
    ModelImage(String, rig::message::ImageMediaType),
    ModelPdf(String),
}

fn decode_bytes_for_model(
    bytes: &[u8],
    ext: &str,
    label: &str,
    line_range: Option<&str>,
    is_mention: bool,
    supports_images: bool,
) -> Result<DecodedAttachment, String> {
    if bytes.len() as u64 > config::MAX_ATTACHMENT_SOURCE_BYTES {
        return Err(format!(
            "{label} is too large to attach ({} MB, limit {} MB)",
            bytes.len() as u64 / (1024 * 1024),
            config::MAX_ATTACHMENT_SOURCE_BYTES / (1024 * 1024)
        ));
    }
    if crate::media::is_raster_extension(ext) {
        if !supports_images {
            return Err(format!("{label} is an image but the selected model cannot read images"));
        }
        let (b64, media) = crate::media::encode_native_image_for_user(bytes, ext)
            .map_err(|e| format!("cannot prepare image {label}: {e}"))?;
        return Ok(DecodedAttachment::ModelImage(b64, media));
    }
    if crate::media::is_pdf_extension(ext) {
        if bytes.is_empty() {
            return Err(format!("{label} is empty"));
        }
        return Ok(DecodedAttachment::ModelPdf(base64::engine::general_purpose::STANDARD.encode(bytes)));
    }
    if crate::util::looks_binary(bytes) {
        return Err(format!("{label} is a binary file and cannot be attached as text"));
    }
    let raw_text = String::from_utf8_lossy(bytes);
    let (content, label_with_range) = match line_range {
        Some(lr) => {
            let (start, end) = parse_line_range(lr);
            (window_lines(&raw_text, start, end), format!("{label}{lr}"))
        }
        None => (window_lines(&raw_text, None, None), label.to_string()),
    };
    let kind = if is_mention { "mention" } else { "file" };
    Ok(DecodedAttachment::ModelText(format!("Attached {kind} `{label_with_range}`:\n{content}")))
}

pub async fn build_user_message(
    ops: &dyn WorkspaceRuntime,
    prompt: &str,
    attachments: &[AttachmentRef],
    supports_images: bool,
) -> Result<BuiltUserMessage, String> {
    let mut notes = Vec::new();
    let mut history_parts = Vec::new();
    let mut model_text_parts = Vec::new();
    let mut model_media_parts = Vec::new();
    let mut successful_attachments = 0usize;

    let trimmed_prompt = prompt.trim();
    if !trimmed_prompt.is_empty() {
        model_text_parts.push(UserContent::text(prompt.to_string()));
        history_parts.push(HistoryUserPart::Text { text: prompt.to_string() });
    }

    let mut total_bytes = 0usize;
    let mut total_count = 0usize;
    let byte_budget = config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES;

    for attachment in attachments.iter().filter(|a| a.raw_bytes.is_some()) {
        if total_count >= MAX_TOTAL_ATTACHMENT_COUNT {
            notes.push(format!("{} skipped: attachment count limit reached", attachment.name));
            continue;
        }
        let Some(bytes) = attachment.raw_bytes.as_deref() else { continue };
        if total_bytes.saturating_add(bytes.len()) > byte_budget {
            notes.push(format!("{} skipped: aggregate attachment byte budget exceeded", attachment.name));
            continue;
        }
        total_bytes += bytes.len();
        total_count += 1;

        let ext = crate::util::lowercase_extension_str(&attachment.name);
        let sha = attachment.sha256.clone().unwrap_or_else(|| sha256_hex(bytes));
        let blob_id = attachment.blob_id.clone().unwrap_or_else(|| sha.clone());
        let mime = attachment.mime_type.clone().unwrap_or_else(|| {
            if crate::media::is_pdf_extension(&ext) {
                "application/pdf".to_string()
            } else if crate::media::is_raster_extension(&ext) {
                format!("image/{ext}")
            } else {
                "application/octet-stream".to_string()
            }
        });
        let size_bytes = attachment.size_bytes.unwrap_or(bytes.len() as u64);

        match decode_bytes_for_model(bytes, &ext, &attachment.name, None, false, supports_images) {
            Ok(DecodedAttachment::ModelText(text)) => {
                model_text_parts.push(UserContent::text(text));
                history_parts.push(HistoryUserPart::Document {
                    blob_id,
                    sha256: sha,
                    mime_type: mime,
                    size_bytes,
                    name: attachment.name.clone(),
                    path: (!attachment.path.trim().is_empty()).then(|| attachment.path.clone()),
                });
                successful_attachments += 1;
            }
            Ok(DecodedAttachment::ModelImage(b64, media)) => {
                model_media_parts.push(UserContent::image_base64(b64, Some(media), Some(ImageDetail::Auto)));
                history_parts.push(HistoryUserPart::Image {
                    blob_id,
                    sha256: sha,
                    mime_type: mime,
                    size_bytes,
                    width: attachment.width,
                    height: attachment.height,
                    name: attachment.name.clone(),
                });
                successful_attachments += 1;
            }
            Ok(DecodedAttachment::ModelPdf(b64)) => {
                model_media_parts.push(UserContent::document_base64(b64, Some(rig::message::DocumentMediaType::PDF)));
                history_parts.push(HistoryUserPart::Document {
                    blob_id,
                    sha256: sha,
                    mime_type: "application/pdf".to_string(),
                    size_bytes,
                    name: attachment.name.clone(),
                    path: (!attachment.path.trim().is_empty()).then(|| attachment.path.clone()),
                });
                successful_attachments += 1;
            }
            Err(err) => notes.push(err),
        }
    }

    struct WorkspaceRef {
        name: String,
        line_range: Option<String>,
        is_mention: bool,
        blob_id: Option<String>,
    }

    let mut grouped: BTreeMap<String, Vec<WorkspaceRef>> = BTreeMap::new();
    for attachment in attachments.iter().filter(|a| a.raw_bytes.is_none()) {
        match ops.resolve_in_workspace(&attachment.path) {
            Ok(resolved) => grouped.entry(resolved).or_default().push(WorkspaceRef {
                name: attachment.name.clone(),
                line_range: None,
                is_mention: false,
                blob_id: attachment.blob_id.clone(),
            }),
            Err(error) => notes.push(format!("{} could not be attached: {error}", attachment.name)),
        }
    }
    for (resolved, line_range) in collect_mentioned_paths(ops, prompt).await {
        let label = ops.display_relative(&resolved);
        grouped.entry(resolved).or_default().push(WorkspaceRef {
            name: crate::util::basename(&label),
            line_range,
            is_mention: true,
            blob_id: None,
        });
    }

    let mut to_read = Vec::new();
    for (resolved, refs) in grouped {
        if total_count >= MAX_TOTAL_ATTACHMENT_COUNT {
            notes.push(format!("{} skipped: attachment count limit reached", ops.display_relative(&resolved)));
            continue;
        }
        match ops.stat(&resolved).await {
            Ok(stat) if stat.is_file => {
                if stat.size > config::MAX_ATTACHMENT_SOURCE_BYTES {
                    notes.push(format!(
                        "{} is too large to attach ({} MB, limit {} MB)",
                        ops.display_relative(&resolved),
                        stat.size / (1024 * 1024),
                        config::MAX_ATTACHMENT_SOURCE_BYTES / (1024 * 1024)
                    ));
                    continue;
                }
                if total_bytes.saturating_add(stat.size as usize) > byte_budget {
                    notes.push(format!("{} skipped: aggregate attachment byte budget exceeded", ops.display_relative(&resolved)));
                    continue;
                }
                total_bytes += stat.size as usize;
                total_count += 1;
                to_read.push((resolved, refs));
            }
            Ok(_) => notes.push(format!("{} could not be attached: not a file", ops.display_relative(&resolved))),
            Err(error) => notes.push(format!("{} could not be attached: {error}", ops.display_relative(&resolved))),
        }
    }

    let read_results = join_all(to_read.into_iter().map(|(resolved, refs)| async move {
        let label = ops.display_relative(&resolved);
        let bytes_res = ops
            .read_bytes(&resolved, Some(config::MAX_ATTACHMENT_SOURCE_BYTES))
            .await
            .map_err(|e| format!("cannot read attachment {label}: {e}"));
        (label, refs, bytes_res)
    }))
    .await;

    for (label, refs, bytes_res) in read_results {
        let bytes = match bytes_res {
            Ok(b) => b,
            Err(err) => {
                notes.push(err);
                continue;
            }
        };
        let ext = crate::util::lowercase_extension_str(&label);
        let sha = sha256_hex(&bytes);
        let size_bytes = bytes.len() as u64;
        for r in refs {
            match decode_bytes_for_model(&bytes, &ext, &label, r.line_range.as_deref(), r.is_mention, supports_images) {
                Ok(DecodedAttachment::ModelText(text)) => {
                    model_text_parts.push(UserContent::text(text));
                    history_parts.push(HistoryUserPart::WorkspaceFile {
                        path: label.clone(),
                        name: r.name,
                        line_range: r.line_range,
                        is_mention: r.is_mention,
                    });
                    successful_attachments += 1;
                }
                Ok(DecodedAttachment::ModelImage(b64, media)) => {
                    model_media_parts.push(UserContent::image_base64(b64, Some(media), Some(ImageDetail::Auto)));
                    if !r.is_mention {
                        history_parts.push(HistoryUserPart::Image {
                            blob_id: r.blob_id.unwrap_or_else(|| sha.clone()),
                            sha256: sha.clone(),
                            mime_type: format!("image/{ext}"),
                            size_bytes,
                            width: None,
                            height: None,
                            name: r.name,
                        });
                    }
                    successful_attachments += 1;
                }
                Ok(DecodedAttachment::ModelPdf(b64)) => {
                    model_media_parts.push(UserContent::document_base64(b64, Some(rig::message::DocumentMediaType::PDF)));
                    if !r.is_mention {
                        history_parts.push(HistoryUserPart::Document {
                            blob_id: r.blob_id.unwrap_or_else(|| sha.clone()),
                            sha256: sha.clone(),
                            mime_type: "application/pdf".to_string(),
                            size_bytes,
                            name: r.name,
                            path: Some(label.clone()),
                        });
                    }
                    successful_attachments += 1;
                }
                Err(err) => notes.push(err),
            }
        }
    }

    model_text_parts.extend(model_media_parts);
    if trimmed_prompt.is_empty() && successful_attachments == 0 {
        let reason = if notes.is_empty() { "no prompt or attachments provided".to_string() } else { notes.join("; ") };
        return Err(format!("cannot proceed with request: {reason}"));
    }
    if !notes.is_empty() {
        let note_text = format!("Some attachments were not included: {}", notes.join("; "));
        model_text_parts.push(UserContent::text(note_text.clone()));
        history_parts.push(HistoryUserPart::Note { text: note_text });
    }
    Ok(BuiltUserMessage {
        message: Message::User { content: model_text_parts },
        history_event: ChatEvent::User { content: history_parts },
        notes,
    })
}
