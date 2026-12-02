use base64::Engine;
use rig::message::ImageMediaType;

use crate::error::{AppError, AppResult};

pub const RASTER_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "heic", "heif"];

pub fn is_raster_extension(ext: &str) -> bool {
    RASTER_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

pub fn is_image_mime(mime: &str) -> bool {
    mime.trim().to_ascii_lowercase().starts_with("image/")
}

pub fn is_image_ext(name: &str) -> bool {
    name.rsplit('.')
        .next()
        .filter(|_| name.contains('.'))
        .is_some_and(is_raster_extension)
}

pub fn is_pdf_extension(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("pdf")
}

fn extension_image_media_type(ext: &str) -> Option<ImageMediaType> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some(ImageMediaType::PNG),
        "jpg" | "jpeg" => Some(ImageMediaType::JPEG),
        "webp" => Some(ImageMediaType::WEBP),
        "heic" => Some(ImageMediaType::HEIC),
        "heif" => Some(ImageMediaType::HEIF),
        _ => None,
    }
}

pub fn detect_image_media_type(bytes: &[u8], ext: &str) -> Option<ImageMediaType> {
    ImageMediaType::sniff(bytes).or_else(|| extension_image_media_type(ext))
}

pub fn encode_native_image_for_user(bytes: &[u8], ext: &str) -> AppResult<(String, ImageMediaType)> {
    let media = detect_image_media_type(bytes, ext)
        .filter(|m| {
            matches!(
                m,
                ImageMediaType::PNG
                    | ImageMediaType::JPEG
                    | ImageMediaType::WEBP
                    | ImageMediaType::HEIC
                    | ImageMediaType::HEIF
            )
        })
        .ok_or_else(|| {
            AppError::other(format!(
                "unsupported image format '{ext}' for Gemini native input (supported: png, jpg, webp, heic, heif)"
            ))
        })?;
    Ok((base64::engine::general_purpose::STANDARD.encode(bytes), media))
}

pub fn encode_native_image_for_tool(bytes: &[u8], ext: &str) -> AppResult<(String, ImageMediaType)> {
    let media = detect_image_media_type(bytes, ext)
        .filter(|m| matches!(m, ImageMediaType::PNG | ImageMediaType::JPEG | ImageMediaType::WEBP))
        .ok_or_else(|| {
            AppError::other(format!(
                "unsupported image format '{ext}' for tool image response (supported: png, jpg, webp)"
            ))
        })?;
    Ok((base64::engine::general_purpose::STANDARD.encode(bytes), media))
}

pub fn image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return (w > 0 && h > 0).then_some((w, h));
    }
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return (w > 0 && h > 0).then_some((w, h));
    }
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let chunk = &bytes[12..16];
        if chunk == b"VP8 " && bytes[23..26] == [0x9d, 0x01, 0x2a] {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3fff) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3fff) as u32;
            return (w > 0 && h > 0).then_some((w, h));
        } else if chunk == b"VP8L" && bytes[20] == 0x2f {
            let b = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (b & 0x3fff) + 1;
            let h = ((b >> 14) & 0x3fff) + 1;
            return (w > 0 && h > 0).then_some((w, h));
        } else if chunk == b"VP8X" {
            let w = (u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]) & 0xffffff) + 1;
            let h = (u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]) & 0xffffff) + 1;
            return (w > 0 && h > 0).then_some((w, h));
        }
    }
    if bytes.len() >= 4 && bytes[0] == 0xff && bytes[1] == 0xd8 {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xff {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xd8 || marker == 0xd9 || (0xd0..=0xd7).contains(&marker) || marker == 0x01 {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) && seg_len >= 7 {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                return (w > 0 && h > 0).then_some((w, h));
            }
            i += seg_len;
        }
    }
    None
}

