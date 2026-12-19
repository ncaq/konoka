//! バイナリ全体のend-to-endテスト。
//!
//! フックとして実際に使われる、
//! 「stdinのJSON → stdoutの書き換えのJSONか警告のJSON、または無出力」という契約を、
//! ビルドされたバイナリを起動して検証する。

use std::io::Write;
use std::process::{Command, Output, Stdio};

/// ビルド済みバイナリに標準入力を渡して実行し、出力と終了ステータスを返す。
fn run_with_stdin(input: &str) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_rm-to-trash"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("binary should spawn");
    child
        .stdin
        .as_mut()
        .expect("stdin should be piped")
        .write_all(input.as_bytes())
        .expect("stdin write should succeed");
    child
        .wait_with_output()
        .expect("binary should run to completion")
}

/// 出力を期待する入力を実行し、stdoutのJSONを返す。
fn output_json(input: &str) -> serde_json::Value {
    let output = run_with_stdin(input);
    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).expect("stdout should be utf-8");
    serde_json::from_str(stdout.trim_end()).expect("stdout should be valid JSON")
}

#[test]
fn rewrites_rm() {
    let value = output_json(r#"{"tool_input": {"command": "rm foo"}}"#);
    let specific = &value["hookSpecificOutput"];
    assert_eq!(specific["hookEventName"], "PreToolUse");
    assert_eq!(specific["permissionDecision"], "allow");
    assert_eq!(specific["updatedInput"]["command"], "trash foo");
}

#[test]
fn warns_about_unparsable_command() {
    let value = output_json(r#"{"tool_input": {"command": "rm \"unterminated"}}"#);
    assert!(value["systemMessage"].is_string());
    assert!(value.get("hookSpecificOutput").is_none());
}

#[test]
fn stays_silent_for_unrelated_command() {
    let output = run_with_stdin(r#"{"tool_input": {"command": "ls foo"}}"#);
    assert!(output.status.success());
    assert!(output.stdout.is_empty(), "stdout should be empty");
    assert!(output.stderr.is_empty(), "stderr should be empty");
}

#[test]
fn fails_on_invalid_json() {
    let output = run_with_stdin("not json");
    assert!(!output.status.success(), "exit status should be non-zero");
    assert!(output.stdout.is_empty(), "stdout should be empty");
    // パニックメッセージがユーザにとって原因を知る唯一の手掛かりになる。
    assert!(!output.stderr.is_empty(), "stderr should explain the error");
}
