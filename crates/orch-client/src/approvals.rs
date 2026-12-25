use orch_protocol::ApprovalDecision;

use crate::models::ClientApprovalOption;

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn approval_options_for_command(workspace_name: &str) -> Vec<ClientApprovalOption> {
    let clean = workspace_name.trim();
    let ws_label = if clean.is_empty() {
        "Always allow in this workspace".to_string()
    } else {
        format!("Always allow in {clean}")
    };
    vec![
        ClientApprovalOption {
            decision: ApprovalDecision::AllowOnce,
            label: "Allow once".to_string(),
            icon: "check".to_string(),
        },
        ClientApprovalOption {
            decision: ApprovalDecision::AlwaysAllowCommand,
            label: "Always allow this command".to_string(),
            icon: "terminal".to_string(),
        },
        ClientApprovalOption {
            decision: ApprovalDecision::AlwaysAllowWorkspace,
            label: ws_label,
            icon: "folder".to_string(),
        },
        ClientApprovalOption {
            decision: ApprovalDecision::Deny,
            label: "Deny".to_string(),
            icon: "x".to_string(),
        },
    ]
}
