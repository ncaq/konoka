//! フックの入力の読み込みと、判断の出力の形式のテスト。

mod common;

use common::*;
use serde_json::{Value, json};
use std::io::{Read, Write};

/// 拒否を期待する入力を渡して、出力をJSONとして返す。
fn output_json(input: &str) -> Value {
    let output = run_raw(input).expect("run should succeed");
    serde_json::from_str(output.trim_end()).expect("output should be valid JSON")
}

#[test]
fn reads_minimal_input() {
    let value = output_json(r#"{"tool_input": {"command": "sed -i s/a/b/ foo"}}"#);
    assert_eq!(value["hookSpecificOutput"]["permissionDecision"], "deny");
}

#[test]
fn reads_input_with_extra_fields() {
    let input = r#"{
        "tool_input": {
            "command": "sed -i s/a/b/ foo",
            "description": "replace a with b",
            "timeout": 30
        },
        "session_id": "abc123"
    }"#;
    assert_eq!(
        output_json(input)["hookSpecificOutput"]["permissionDecision"],
        "deny"
    );
}

#[test]
fn fails_on_invalid_json() {
    assert!(run_raw("not json").is_err());
}

#[test]
fn fails_on_empty_input() {
    assert!(run_raw("").is_err());
}

#[test]
fn fails_on_missing_tool_input() {
    assert!(run_raw("{}").is_err());
}

#[test]
fn fails_on_missing_command() {
    assert!(run_raw(r#"{"tool_input": {}}"#).is_err());
}

#[test]
fn propagates_read_errors() {
    struct FailingReader;
    impl Read for FailingReader {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("simulated failure"))
        }
    }
    let mut output = Vec::new();
    assert!(prefer_builtin_update::run(FailingReader, &mut output).is_err());
    assert!(output.is_empty(), "nothing should be written");
}

#[test]
fn writes_deny_as_single_line_json() {
    let output = run_command("sed -i s/a/b/ foo");
    assert!(output.ends_with('\n'), "output should end with newline");
    let trimmed = output.trim_end_matches('\n');
    assert!(!trimmed.contains('\n'), "JSON body should be a single line");
}

#[test]
fn writes_deny_structure() {
    let value = output_json(r#"{"tool_input": {"command": "sed -i s/a/b/ foo"}}"#);
    // 拒否理由は前置きなどを足さずにそのまま載せる。
    assert_eq!(
        value,
        json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": concat!(
                    "Do not use sed or awk for any purpose. ",
                    "Use the Edit tool to modify files.",
                ),
            }
        }),
    );
}

#[test]
fn writes_warning_with_only_system_message() {
    let output = run_command("for f (*.txt) echo $f");
    assert!(output.ends_with('\n'), "output should end with newline");
    let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
    // 許可や拒否の判断を含めると通常の承認フローを飛ばしてしまう。
    let object = value.as_object().expect("output should be an object");
    assert_eq!(
        object.keys().collect::<Vec<_>>(),
        ["systemMessage"],
        "{value}"
    );
}

#[test]
fn writes_nothing_for_undetected_command() {
    assert_eq!(run_command("ls -la"), "");
}

#[test]
fn propagates_write_errors() {
    struct FailingWriter;
    impl Write for FailingWriter {
        fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("simulated failure"))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let input = r#"{"tool_input": {"command": "sed -i s/a/b/ foo"}}"#;
    assert!(prefer_builtin_update::run(input.as_bytes(), FailingWriter).is_err());
    let input = r#"{"tool_input": {"command": "for f (*.txt) echo $f"}}"#;
    assert!(prefer_builtin_update::run(input.as_bytes(), FailingWriter).is_err());
}
