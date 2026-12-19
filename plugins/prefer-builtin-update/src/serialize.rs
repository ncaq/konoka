//! Claude CodeのPreToolUseフックI/O用JSONのシリアライズとデシリアライズ。

use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct ToolInput {
    pub command: String,
}

#[derive(Deserialize)]
pub struct HookInput {
    pub tool_input: ToolInput,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookOutput {
    hook_specific_output: HookSpecificOutput,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HookSpecificOutput {
    hook_event_name: &'static str,
    permission_decision: &'static str,
    permission_decision_reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarningOutput {
    system_message: String,
}

pub fn decode_hook_input(input: &str) -> serde_json::Result<HookInput> {
    serde_json::from_str(input)
}

/// 警告文からユーザへの警告用のフック出力を組み立てる。
///
/// 許可も拒否も決めないので、ツールの呼び出しは通常の承認フローへ進む。
pub fn mk_warning_output(message: &str) -> WarningOutput {
    WarningOutput {
        system_message: message.to_owned(),
    }
}

/// 拒否理由から拒否用のフック出力を組み立てる。
pub fn mk_deny_output(reason: &str) -> HookOutput {
    HookOutput {
        hook_specific_output: HookSpecificOutput {
            hook_event_name: "PreToolUse",
            permission_decision: "deny",
            permission_decision_reason: reason.to_owned(),
        },
    }
}
