use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use rig::completion::Message;
use rig::conversation::{FILE_CLOSE, FILE_OPEN, UNATTACHED_CLOSE, UNATTACHED_OPEN};
use rig::message::{ImageDetail, MimeType, UserContent};
use rig_tools::attach::attachments as collect_attach;
use rig_tools::workspace::{Root, Stat, Workspace};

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

fn format_attached_file_reference(
    name: &str,
    workspace_path: &str,
    mime: &str,
    size_bytes: u64,
) -> String {
    let target = if workspace_path.trim().is_empty() {
        name
    } else {
        workspace_path
    };
    format!(
        "{FILE_OPEN}{target}\">\nAttached file: {name}\nWorkspace path: {target}\nMIME type: {mime}\nSize: {size_bytes} bytes\nUse your workspace and shell tools on `{target}` to inspect or process this file.{FILE_CLOSE}"
    )
}

pub async fn build_user_message(
    workspace: &Arc<dyn Workspace>,
    base: Option<&Path>,
    prompt: &str,
    attachments: &[AttachmentRef],
    supports_images: bool,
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
            push_explicit(
                format!("{} skipped: attachment count limit reached", attachment.name),
                &mut notes,
                &mut explicit_notes,
            );
            continue;
        }
        let Some(bytes) = attachment.raw_bytes.as_deref() else { continue };
        let size_bytes = bytes.len() as u64;
        if size_bytes > config::MAX_ATTACHMENT_SOURCE_BYTES {
            push_explicit(
                format!(
                    "{} is too large to attach ({} MB, limit {} MB)",
                    attachment.name,
                    size_bytes / (1024 * 1024),
                    config::MAX_ATTACHMENT_SOURCE_BYTES / (1024 * 1024)
                ),
                &mut notes,
                &mut explicit_notes,
            );
            continue;
        }
        if total_bytes.saturating_add(bytes.len()) > byte_budget {
            push_explicit(
                format!("{} skipped: aggregate attachment byte budget exceeded", attachment.name),
                &mut notes,
                &mut explicit_notes,
            );
            continue;
        }
        let ext = crate::util::lowercase_extension_str(&attachment.name);
        let native_image = crate::media::detect_image_media_type(bytes, &ext);
        let mime = attachment
            .mime_type
            .clone()
            .filter(|m| !m.trim().is_empty())
            .or_else(|| native_image.as_ref().map(|m| m.to_mime_type().to_string()))
            .unwrap_or_else(|| {
                mime_guess::from_path(&attachment.name)
                    .first_or_octet_stream()
                    .essence_str()
                    .to_string()
            });

        if native_image.is_some() {
            if !supports_images {
                push_explicit(
                    format!("{} is an image but the selected model cannot read images", attachment.name),
                    &mut notes,
                    &mut explicit_notes,
                );
                continue;
            }
            match crate::media::encode_native_image_for_user(bytes, &ext) {
                Ok((b64, media)) => {
                    total_bytes += bytes.len();
                    total_count += 1;
                    model_media_parts.push(UserContent::image_base64(
                        b64,
                        Some(media),
                        Some(ImageDetail::Auto),
                    ));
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
                Err(e) => {
                    push_explicit(
                        format!("cannot prepare image {}: {e}", attachment.name),
                        &mut notes,
                        &mut explicit_notes,
                    );
                }
            }
        } else {
            total_bytes += bytes.len();
            total_count += 1;
            let ref_text = format_attached_file_reference(
                &attachment.name,
                &attachment.path,
                &mime,
                size_bytes,
            );
            model_text_parts.push(UserContent::text(ref_text));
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
    }

    let workspace_refs: Vec<AttachmentRef> = attachments
        .iter()
        .filter(|a| a.raw_bytes.is_none())
        .cloned()
        .collect();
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
                            notes.push(format!(
                                "{label} is an image but the selected model cannot read images"
                            ));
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
                push_explicit(
                    format!("{} skipped: attachment count limit reached", att.name),
                    &mut notes,
                    &mut explicit_notes,
                );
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
                    push_explicit(
                        format!("{} could not be attached: {e}", att.name),
                        &mut notes,
                        &mut explicit_notes,
                    );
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
            let ext = crate::util::lowercase_extension(&resolved);
            let is_img_candidate = att.is_image || crate::media::is_raster_extension(&ext);
            let ws_read = workspace.clone();
            let path_read = resolved.clone();
            let label_read = label.clone();
            let stat_res = rig_tools::blocking(move || match ws_read.stat(&path_read) {
                Ok(Stat::File { size, .. }) => {
                    if size > config::MAX_ATTACHMENT_SOURCE_BYTES {
                        return Ok(Err(format!(
                            "{label_read} is too large to attach ({} MB, limit {} MB)",
                            size / (1024 * 1024),
                            config::MAX_ATTACHMENT_SOURCE_BYTES / (1024 * 1024)
                        )));
                    }
                    if is_img_candidate {
                        match ws_read.read(&path_read, config::MAX_ATTACHMENT_SOURCE_BYTES) {
                            Ok(c) => Ok(Ok((size, Some(c.bytes)))),
                            Err(e) => Ok(Err(format!("cannot read attachment {label_read}: {e}"))),
                        }
                    } else {
                        Ok(Ok((size, None)))
                    }
                }
                Ok(_) => Ok(Err(format!("{label_read} could not be attached: not a file"))),
                Err(e) => Ok(Err(format!("{label_read} could not be attached: {e}"))),
            })
            .await;

            let (size_bytes, maybe_bytes) = match stat_res {
                Ok(Ok(res)) => res,
                Ok(Err(err)) => {
                    push_explicit(err, &mut notes, &mut explicit_notes);
                    continue;
                }
                Err(err) => {
                    push_explicit(
                        format!("cannot read attachment {}: {err}", att.name),
                        &mut notes,
                        &mut explicit_notes,
                    );
                    continue;
                }
            };

            if let Some(bytes) = maybe_bytes
                && crate::media::detect_image_media_type(&bytes, &ext).is_some()
            {
                if total_bytes.saturating_add(bytes.len()) > byte_budget {
                    push_explicit(
                        format!("{} skipped: aggregate attachment byte budget exceeded", att.name),
                        &mut notes,
                        &mut explicit_notes,
                    );
                    continue;
                }
                if !supports_images {
                    push_explicit(
                        format!("{} is an image but the selected model cannot read images", att.name),
                        &mut notes,
                        &mut explicit_notes,
                    );
                    continue;
                }
                match crate::media::encode_native_image_for_user(&bytes, &ext) {
                    Ok((b64, media)) => {
                        let mime = media.to_mime_type().to_string();
                        total_bytes += bytes.len();
                        total_count += 1;
                        model_media_parts.push(UserContent::image_base64(
                            b64,
                            Some(media),
                            Some(ImageDetail::Auto),
                        ));
                        attachment_views.push(AttachmentView {
                            name: att.name,
                            path: Some(label),
                            blob_id: att.blob_id,
                            mime_type: Some(mime),
                            size_bytes: Some(size_bytes),
                            width: crate::media::image_dimensions(&bytes).map(|(w, _)| w),
                            height: crate::media::image_dimensions(&bytes).map(|(_, h)| h),
                            line_range: None,
                            is_image: true,
                        });
                        successful += 1;
                    }
                    Err(e) => {
                        push_explicit(
                            format!("cannot prepare image {}: {e}", att.name),
                            &mut notes,
                            &mut explicit_notes,
                        );
                    }
                }
            } else {
                let mime = att.mime_type.clone().unwrap_or_else(|| {
                    mime_guess::from_path(&label)
                        .first_or_octet_stream()
                        .essence_str()
                        .to_string()
                });
                total_count += 1;
                let ref_text = format_attached_file_reference(&att.name, &label, &mime, size_bytes);
                model_text_parts.push(UserContent::text(ref_text));
                attachment_views.push(AttachmentView {
                    name: att.name,
                    path: Some(label),
                    blob_id: att.blob_id,
                    mime_type: Some(mime),
                    size_bytes: Some(size_bytes),
                    width: None,
                    height: None,
                    line_range: None,
                    is_image: false,
                });
                successful += 1;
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
        let reason = if notes.is_empty() {
            "no prompt or attachments provided".to_string()
        } else {
            notes.join("; ")
        };
        return Err(format!("cannot proceed with request: {reason}"));
    }
    for note in unattached_parts {
        model_text_parts.push(UserContent::text(note));
    }
    if !explicit_notes.is_empty() {
        let note_text = format!(
            "{UNATTACHED_OPEN}attachments\">\n{}{UNATTACHED_CLOSE}",
            explicit_notes.join("; ")
        );
        model_text_parts.push(UserContent::text(note_text));
    }
    Ok(BuiltUserMessage {
        message: Message::User {
            content: model_text_parts,
        },
        attachments: attachment_views,
        notes,
    })
}
