//! `rm_to_trash::run`を呼び出して結果を取り出す、テスト共通の補助関数。
//!
//! 各テストファイルは使う関数だけを使うので、使わない関数の警告を抑える。
#![allow(dead_code)]

use serde_json::{Value, json};

/// フックの入力のJSONを`run`に渡して、書き込まれた出力を返す。
pub fn run_raw(input: &[u8]) -> Result<String, Box<dyn std::error::Error>> {
    let mut output = Vec::new();
    rm_to_trash::run(input, &mut output)?;
    Ok(String::from_utf8(output).expect("output should be utf-8"))
}

/// `tool_input`を`run`に渡して、書き込まれた出力を返す。
pub fn run_tool_input(tool_input: Value) -> String {
    let input = json!({ "tool_input": tool_input }).to_string();
    run_raw(input.as_bytes()).expect("run should succeed")
}

/// コマンドを`run`に渡して、書き込まれた出力を返す。
pub fn run_command(command: &str) -> String {
    run_tool_input(json!({ "command": command }))
}

/// コマンドを`run`に渡して、出力をJSONとして返す。何も出力しなければ`None`。
pub fn output_json(command: &str) -> Option<Value> {
    let output = run_command(command);
    (!output.is_empty())
        .then(|| serde_json::from_str(output.trim_end()).expect("output should be valid JSON"))
}

/// コマンドを書き換えた結果。書き換えなければ`None`。
///
/// 警告を出力した場合も書き換えてはいないので`None`になる。
pub fn rewrite(command: &str) -> Option<String> {
    let value = output_json(command)?;
    let rewritten = value["hookSpecificOutput"]["updatedInput"]["command"].as_str()?;
    Some(rewritten.to_owned())
}

/// コマンドを書き換えて、確認なしで承認させたか。
pub fn auto_approved(command: &str) -> bool {
    output_json(command)
        .is_some_and(|value| value["hookSpecificOutput"]["permissionDecision"] == "allow")
}

/// コマンドを構文解析できなかったことの警告文。警告しなければ`None`。
pub fn warning(command: &str) -> Option<String> {
    let value = output_json(command)?;
    Some(value["systemMessage"].as_str()?.to_owned())
}

/// 何も出力しなかったか。
pub fn is_silent(command: &str) -> bool {
    run_command(command).is_empty()
}

/// コマンドの中にただ1つある`rm`だけを`trash`に置き換えた文字列。
pub fn with_only_rm_replaced(command: &str) -> String {
    assert_eq!(command.matches("rm").count(), 1, "{command}");
    command.replacen("rm", "trash", 1)
}
