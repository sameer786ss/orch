use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use orch_protocol::events::{
    ActiveTurnSnapshot, BlobRef, ChatEvent, DictationEvent, HistoryUserPart, LiveTurnItem,
    SessionPageResponse, SessionRecord, SessionRecordPage, SessionStreamEvent, SessionSummary,
    TerminalEvent, ToolDisplayInfo, ToolIcon, ToolStatus, TurnUsage, UserEvent,
};
use orch_protocol::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthHandoffRequest, AuthHandoffResponse,
    AuthUserDto, BootstrapResponse, BudgetDto, ClientLimits, CloudDirListing, CloudFileContent,
    CloudFileEntry, CloudFileListResponse, CloudProjectDto, CloudTreeEntry, ConnectorAccountDto,
    ConnectorCatalogEntry, ConnectorDto, FileEntry, LocalOrchdInfo, ModelInfo,
    TerminalTicketResponse, TranscribeTicketResponse, UserDisplay,
};
use orch_protocol::views::{
    ActiveTurnView, AttachmentView, ChatMessageView, MessageItemView, MessageRole, SessionPatch,
    SessionViewState,
};
use ts_rs::{Config, TS};

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let out_dir = manifest_dir.join("../../apps/ui/src/lib/generated");
    if out_dir.exists() {
        fs::remove_dir_all(&out_dir).expect("clear generated TS directory");
    }
    fs::create_dir_all(&out_dir).expect("create generated TS directory");

    let cfg = Config::new().with_out_dir(&out_dir).with_large_int("number");

    macro_rules! export_all {
        ($($ty:ty),* $(,)?) => {
            $(<$ty>::export_all(&cfg).unwrap_or_else(|e| panic!("failed to export {}: {e}", stringify!($ty)));)*
        };
    }

    export_all!(
        BlobRef,
        HistoryUserPart,
        ToolIcon,
        ToolDisplayInfo,
        ToolStatus,
        TurnUsage,
        ChatEvent,
        LiveTurnItem,
        ActiveTurnSnapshot,
        SessionStreamEvent,
        SessionRecord,
        SessionRecordPage,
        SessionSummary,
        SessionPageResponse,
        UserEvent,
        TerminalEvent,
        DictationEvent,
        MessageRole,
        AttachmentView,
        MessageItemView,
        ChatMessageView,
        ActiveTurnView,
        SessionViewState,
        SessionPatch,
        ModelInfo,
        ClientLimits,
        BudgetDto,
        BootstrapResponse,
        CloudProjectDto,
        CloudFileEntry,
        CloudFileListResponse,
        CloudTreeEntry,
        CloudDirListing,
        CloudFileContent,
        ConnectorCatalogEntry,
        ConnectorAccountDto,
        ConnectorDto,
        UserDisplay,
        FileEntry,
        TerminalTicketResponse,
        TranscribeTicketResponse,
        LocalOrchdInfo,
        AuthUserDto,
        AuthHandoffRequest,
        AuthHandoffResponse,
        AuthExchangeRequest,
        AuthExchangeResponse,
    );

    let names: BTreeSet<String> = fs::read_dir(&out_dir)
        .expect("read generated TS directory")
        .flatten()
        .filter_map(|e| {
            e.file_name()
                .to_string_lossy()
                .strip_suffix(".ts")
                .filter(|s| *s != "index")
                .map(str::to_owned)
        })
        .collect();

    let barrel: String = names
        .into_iter()
        .map(|n| format!("export type {{ {n} }} from \"./{n}\";\n"))
        .collect();
    fs::write(out_dir.join("index.ts"), barrel).expect("write generated index.ts");
    println!("Exported TypeScript bindings to {}", out_dir.display());
}
