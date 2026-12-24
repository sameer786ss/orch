use orch_protocol::{DirEntryDto, FileSearchMatchDto, ViewerKind};
use serde::Serialize;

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
    Image {
        path: String,
        mime: String,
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

#[derive(Debug, Clone, serde::Deserialize, Serialize)]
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
}
