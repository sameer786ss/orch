use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use rig::completion::Message;
use rig::conversation::{FILE_CLOSE, FILE_OPEN, UNATTACHED_CLOSE, UNATTACHED_OPEN};
use rig::message::{ImageDetail, UserContent};
use rig_tools::attach::attachments as collect_attach;
use rig_tools::workspace::{Root, Stat, Workspace};
use rig_tools::ReadArgs;

use serde::{Deserialize, Serialize};

use crate::config;
use crate::wire::views::AttachmentView;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRef {
    pub path: String,
    pub name: String,
    pub is_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip)]
    pub raw_bytes: Option<Vec<u8>>,
}

const MAX_TOTAL_ATTACHMENT_COUNT: usize = 32;

pub struct BuiltUserMessage {
    pub message: Message,
    pub attachments: Vec<AttachmentView>,
    pub notes: Vec<String>,
}

fn format_attached_file(label: &str, content: &str) -> String {
    format!("{FILE_OPEN}{label}\">\n{content}{FILE_CLOSE}")
}

fn decode_bytes(
    bytes: &[u8],
    ext: &str,
    label: &str,
    supports_images: bool,
    supports_pdfs: bool,
) -> Result<Result<(String, rig::message::ImageMediaType), String>, String> {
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
        let encoded = crate::media::encode_native_image_for_user(bytes, ext)
            .map_err(|e| format!("cannot prepare image {label}: {e}"))?;
        return Ok(Ok(encoded));
    }
    if crate::media::is_pdf_extension(ext) && !supports_pdfs {
        return Err(format!("{label} is a PDF, which the selected model does not support"));
    }
    if crate::util::looks_binary(bytes) {
        return Err(format!("{label} is a binary file and cannot be attached as text"));
    }
    let raw_text = String::from_utf8_lossy(bytes);
    let shown = ReadArgs::new(label).show(&raw_text);
    Ok(Err(format_attached_file(label, &shown)))
}

pub async fn build_user_message(
    workspace: &Arc<dyn Workspace>,
    base: Option<&Path>,
    prompt: &str,
    attachments: &[AttachmentRef],
    supports_images: bool,
    supports_pdfs: bool,
) -> Result<BuiltUserMessage, String> {
    let mut notes = Vec::new();
    let mut explicit_notes = Vec::new();
    let mut attachment_views = Vec::new();
    let mut model_text_parts = Vec::new();
    let mut model_media_parts = Vec::new();
    let mut unattached_parts = Vec::new();
    let mut successful = 0usize;

    let push_explicit = |msg: String, notes: &mut Vec<String>, explicit: &mut Vec<String>| {
        notes.push(msg.clone());
        explicit.push(msg);
    };

    let trimmed_prompt = prompt.trim();
    if !trimmed_prompt.is_empty() {
        model_text_parts.push(UserContent::text(prompt.to_string()));
    }

    let mut total_bytes = 0usize;
    let mut total_count = 0usize;
    let byte_budget = config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES;

    for attachment in attachments.iter().filter(|a| a.raw_bytes.is_some()) {
        if total_count >= MAX_TOTAL_ATTACHMENT_COUNT {
            push_explicit(format!("{} skipped: attachment count limit reached", attachment.name), &mut notes, &mut explicit_notes);
            continue;
        }
        let Some(bytes) = attachment.raw_bytes.as_deref() else { continue };
        if total_bytes.saturating_add(bytes.len()) > byte_budget {
            push_explicit(format!("{} skipped: aggregate attachment byte budget exceeded", attachment.name), &mut notes, &mut explicit_notes);
            continue;
        }
        let ext = crate::util::lowercase_extension_str(&attachment.name);
        let mime = attachment.mime_type.clone().unwrap_or_else(|| {
            if crate::media::is_raster_extension(&ext) {
                format!("image/{ext}")
            } else {
                "application/octet-stream".to_string()
            }
        });
        let size_bytes = bytes.len() as u64;
        match decode_bytes(bytes, &ext, &attachment.name, supports_images, supports_pdfs) {
            Ok(Err(text)) => {
                total_bytes += bytes.len();
                total_count += 1;
                model_text_parts.push(UserContent::text(text));
                attachment_views.push(AttachmentView {
                    name: attachment.name.clone(),
                    path: (!attachment.path.trim().is_empty()).then(|| attachment.path.clone()),
                    blob_id: attachment.blob_id.clone(),
                    mime_type: Some(mime),
                    size_bytes: Some(size_bytes),
                    width: None,
                    height: None,
                    line_range: None,
                    is_image: false,
                });
                successful += 1;
            }
            Ok(Ok((b64, media))) => {
                total_bytes += bytes.len();
                total_count += 1;
                model_media_parts.push(UserContent::image_base64(b64, Some(media), Some(ImageDetail::Auto)));
                attachment_views.push(AttachmentView {
                    name: attachment.name.clone(),
                    path: (!attachment.path.trim().is_empty()).then(|| attachment.path.clone()),
                    blob_id: attachment.blob_id.clone(),
                    mime_type: Some(mime),
                    size_bytes: Some(size_bytes),
                    width: attachment.width,
                    height: attachment.height,
                    line_range: None,
                    is_image: true,
                });
                successful += 1;
            }
            Err(err) => push_explicit(err, &mut notes, &mut explicit_notes),
        }
    }

    let workspace_refs: Vec<AttachmentRef> =
        attachments.iter().filter(|a| a.raw_bytes.is_none()).cloned().collect();
    if let Some(base) = base.map(Path::to_path_buf) {
        let prompt_owned = prompt.to_string();
        let base_attach = base.clone();
        let ws_attach = workspace.clone();
        if let Ok(attached) = rig_tools::blocking(move || {
            Ok(collect_attach(&prompt_owned, &base_attach, ws_attach.as_ref()))
        })
        .await
        {
            for (label, content) in attached.files {
                if total_count >= MAX_TOTAL_ATTACHMENT_COUNT {
                    notes.push(format!("{label} skipped: attachment count limit reached"));
                    continue;
                }
                match content {
                    UserContent::Image { .. } => {
                        if !supports_images {
                            notes.push(format!("{label} is an image but the selected model cannot read images"));
                        } else {
                            total_count += 1;
                            model_media_parts.push(content);
                            successful += 1;
                        }
                    }
                    _ => {
                        total_count += 1;
                        model_text_parts.push(content);
                        successful += 1;
                    }
                }
            }
            notes.extend(attached.notes);
            notes.extend(attached.warnings);
            unattached_parts.extend(attached.unattached);
        }

        let mut seen_paths = HashSet::new();
        for att in workspace_refs {
            if total_count >= MAX_TOTAL_ATTACHMENT_COUNT {
                push_explicit(format!("{} skipped: attachment count limit reached", att.name), &mut notes, &mut explicit_notes);
                continue;
            }
            let root = Root {
                workspace: workspace.clone(),
                base: Some(base.clone()),
                confine: true,
            };
            let resolved = match root.place(&att.path) {
                Ok(p) => p,
                Err(e) => {
                    push_explicit(format!("{} could not be attached: {e}", att.name), &mut notes, &mut explicit_notes);
                    continue;
                }
            };
            if !seen_paths.insert(resolved.clone()) {
                continue;
            }
            let label = resolved
                .strip_prefix(&base)
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| resolved.to_string_lossy().into_owned());
            let ws_read = workspace.clone();
            let path_read = resolved.clone();
            let read_res = rig_tools::blocking(move || {
                match ws_read.stat(&path_read) {
                    Ok(Stat::File { size, .. }) => {
                        if size > config::MAX_ATTACHMENT_SOURCE_BYTES {
                            return Ok(Err(format!(
                                "{label} is too large to attach ({} MB, limit {} MB)",
                                size / (1024 * 1024),
                                config::MAX_ATTACHMENT_SOURCE_BYTES / (1024 * 1024)
                            )));
                        }
                        match ws_read.read(&path_read, config::MAX_ATTACHMENT_SOURCE_BYTES) {
                            Ok(c) => Ok(Ok(c.bytes)),
                            Err(e) => Ok(Err(format!("cannot read attachment {label}: {e}"))),
                        }
                    }
                    Ok(_) => Ok(Err(format!("{label} could not be attached: not a file"))),
                    Err(e) => Ok(Err(format!("{label} could not be attached: {e}"))),
                }
            })
            .await;

            let bytes = match read_res {
                Ok(Ok(b)) => b,
                Ok(Err(err)) => {
                    push_explicit(err, &mut notes, &mut explicit_notes);
                    continue;
                }
                Err(err) => {
                    push_explicit(format!("cannot read attachment {}: {err}", att.name), &mut notes, &mut explicit_notes);
                    continue;
                }
            };
            if total_bytes.saturating_add(bytes.len()) > byte_budget {
                push_explicit(format!("{} skipped: aggregate attachment byte budget exceeded", att.name), &mut notes, &mut explicit_notes);
                continue;
            }
            let ext = crate::util::lowercase_extension_str(&att.path);
            let size_bytes = bytes.len() as u64;
            match decode_bytes(&bytes, &ext, &att.path, supports_images, supports_pdfs) {
                Ok(Err(text)) => {
                    total_bytes += bytes.len();
                    total_count += 1;
                    model_text_parts.push(UserContent::text(text));
                    attachment_views.push(AttachmentView {
                        name: att.name,
                        path: Some(att.path),
                        blob_id: att.blob_id,
                        mime_type: None,
                        size_bytes: Some(size_bytes),
                        width: None,
                        height: None,
                        line_range: None,
                        is_image: false,
                    });
                    successful += 1;
                }
                Ok(Ok((b64, media))) => {
                    total_bytes += bytes.len();
                    total_count += 1;
                    model_media_parts.push(UserContent::image_base64(b64, Some(media), Some(ImageDetail::Auto)));
                    attachment_views.push(AttachmentView {
                        name: att.name,
                        path: Some(att.path),
                        blob_id: att.blob_id,
                        mime_type: Some(format!("image/{ext}")),
                        size_bytes: Some(size_bytes),
                        width: None,
                        height: None,
                        line_range: None,
                        is_image: true,
                    });
                    successful += 1;
                }
                Err(err) => push_explicit(err, &mut notes, &mut explicit_notes),
            }
        }
    } else if !workspace_refs.is_empty() {
        push_explicit(
            "workspace files cannot be attached without an active workspace".to_string(),
            &mut notes,
            &mut explicit_notes,
        );
    }

    model_text_parts.extend(model_media_parts);
    if trimmed_prompt.is_empty() && successful == 0 {
        let reason = if notes.is_empty() { "no prompt or attachments provided".to_string() } else { notes.join("; ") };
        return Err(format!("cannot proceed with request: {reason}"));
    }
    for note in unattached_parts {
        model_text_parts.push(UserContent::text(note));
    }
    if !explicit_notes.is_empty() {
        let note_text = format!("{UNATTACHED_OPEN}attachments\">\n{}{UNATTACHED_CLOSE}", explicit_notes.join("; "));
        model_text_parts.push(UserContent::text(note_text));
    }
    Ok(BuiltUserMessage {
        message: Message::User { content: model_text_parts },
        attachments: attachment_views,
        notes,
    })
}
