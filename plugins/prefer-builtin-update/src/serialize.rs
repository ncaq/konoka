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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_minimal_input() {
        let input = r#"{"tool_input": {"command": "sed -i s/a/b/ foo"}}"#;
        let decoded = decode_hook_input(input).expect("should decode");
        assert_eq!(decoded.tool_input.command, "sed -i s/a/b/ foo");
    }

    #[test]
    fn decodes_input_with_extra_fields() {
        let input = r#"{
            "tool_input": {
                "command": "sed -i s/a/b/ foo",
                "description": "replace a with b",
                "timeout": 30
            },
            "session_id": "abc123"
        }"#;
        let decoded = decode_hook_input(input).expect("should decode");
        assert_eq!(decoded.tool_input.command, "sed -i s/a/b/ foo");
    }

    #[test]
    fn rejects_invalid_json() {
        assert!(decode_hook_input("not json").is_err());
    }

    #[test]
    fn rejects_missing_tool_input() {
        assert!(decode_hook_input("{}").is_err());
    }

    #[test]
    fn rejects_missing_command() {
        assert!(decode_hook_input(r#"{"tool_input": {}}"#).is_err());
    }

    #[test]
    fn output_contains_expected_fields() {
        let output = mk_deny_output("reason");
        let value = serde_json::to_value(&output).expect("should serialize");

        let specific = &value["hookSpecificOutput"];
        assert_eq!(specific["hookEventName"], "PreToolUse");
        assert_eq!(specific["permissionDecision"], "deny");
        // 拒否理由は前置きなどを足さずにそのまま載せる。
        assert_eq!(specific["permissionDecisionReason"], "reason");
    }

    #[test]
    fn warning_output_contains_only_system_message() {
        let output = mk_warning_output("message");
        let value = serde_json::to_value(&output).expect("should serialize");
        // 許可や拒否の判断を含めると通常の承認フローを飛ばしてしまう。
        assert_eq!(value, serde_json::json!({ "systemMessage": "message" }));
    }
}
