use orch_protocol::{AttachmentModality, DirEntryDto, FileSearchMatchDto, ViewerKind};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ViewFileResult {
    #[serde(rename_all = "camelCase")]
    Text {
        path: String,
        content: String,
        start_line: usize,
        end_line: usize,
        total_lines: usize,
        truncated: bool,
    },
    #[serde(rename_all = "camelCase")]
    Media {
        path: String,
        mime: String,
        #[serde(skip)]
        modality: AttachmentModality,
        #[serde(skip)]
        data_url: String,
        size_bytes: usize,
    },
    #[serde(rename_all = "camelCase")]
    Binary {
        path: String,
        mime: String,
        viewer_kind: ViewerKind,
        size_bytes: usize,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FileEditSpec {
    pub target: String,
    pub replacement: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum RunCommandResult {
    #[serde(rename_all = "camelCase")]
    Exited { exit_code: i32, output: String },
    #[serde(rename_all = "camelCase")]
    Running {
        command_id: String,
        output_so_far: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BgCommandState {
    Running,
    Exited,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandStatusResult {
    pub command_id: String,
    pub status: BgCommandState,
    pub exit_code: Option<i32>,
    pub output: String,
}

#[derive(Debug, Clone)]
pub struct ListDirResult {
    pub entries: Vec<DirEntryDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct SearchFilesResult {
    pub matches: Vec<FileSearchMatchDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct ReadFileBytesResult {
    pub bytes: Vec<u8>,
    pub mime: String,
}

#[derive(Debug, Clone)]
pub struct WriteFileResult {
    pub path: String,
    pub bytes: usize,
    pub lines_added: u32,
    pub lines_removed: u32,
    pub previous_text: Option<String>,
    pub new_text: String,
}

#[derive(Debug, Clone)]
pub struct EditFileResult {
    pub path: String,
    pub lines_added: u32,
    pub lines_removed: u32,
    pub previous_text: String,
    pub new_text: String,
}

/// Line-numbered excerpt of a text file.
#[derive(Debug, Clone)]
pub struct TextSlice {
    pub content: String,
    pub start_line: usize,
    pub end_line: usize,
    pub total_lines: usize,
    pub truncated: bool,
}
