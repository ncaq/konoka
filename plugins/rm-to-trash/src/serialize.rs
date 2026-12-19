//! Claude CodeのPreToolUseフックI/O用JSONのシリアライズとデシリアライズ。

use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct ToolInput {
    pub command: String,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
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
    /// 省略すると、書き換えた後のコマンドがClaude Code側の通常の承認フローで判定される。
    #[serde(skip_serializing_if = "Option::is_none")]
    permission_decision: Option<&'static str>,
    updated_input: ToolInput,
    additional_context: String,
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
/// コマンドの書き換えも承認の判断も含めないので、
/// 元のコマンドがそのまま通常の承認フローへ進む。
pub fn mk_warning_output(message: &str) -> WarningOutput {
    WarningOutput {
        system_message: message.to_owned(),
    }
}

/// 書き換えた内容をClaude Codeへ伝える出力を作る。
///
/// `auto_approve`が`true`の場合だけ、書き換えた後のコマンドを確認なしで承認する。
/// 承認はコマンド全体に及ぶので、`rm`以外のコマンドを含む場合は`false`を渡して通常の承認フローに委ねる。
pub fn mk_hook_output(tool_input: ToolInput, original: &str, auto_approve: bool) -> HookOutput {
    let additional_context = {
        let rewritten = &tool_input.command;
        format!(
            "`rm`コマンドを`trash`コマンドに自動的に書き換えました。\n元: {original}\n後: {rewritten}",
        )
    };
    HookOutput {
        hook_specific_output: HookSpecificOutput {
            hook_event_name: "PreToolUse",
            permission_decision: auto_approve.then_some("allow"),
            updated_input: tool_input,
            additional_context,
        },
    }
}
