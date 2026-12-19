//! フックの入力の読み込みと、出力のJSONの形の検証。

mod common;

use common::{output_json, run_raw, run_tool_input};
use serde_json::{Value, json};
use std::io::{Read, Write};

#[test]
fn reads_input_with_extra_fields() {
    let input = br#"{
        "tool_input": {
            "command": "rm bar",
            "description": "delete bar",
            "timeout": 30
        },
        "session_id": "abc123"
    }"#;
    let output = run_raw(input).expect("should succeed");
    let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
    assert_eq!(
        value["hookSpecificOutput"]["updatedInput"]["command"],
        "trash bar"
    );
}

#[test]
fn preserves_extra_fields_of_tool_input() {
    let output = run_tool_input(json!({
        "command": "rm tmp",
        "description": "delete temp files",
        "timeout": 30,
    }));
    let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
    assert_eq!(
        value["hookSpecificOutput"]["updatedInput"],
        json!({
            "command": "trash tmp",
            "description": "delete temp files",
            "timeout": 30,
        }),
    );
}

#[test]
fn fails_on_invalid_input() {
    for input in [&b"not json"[..], b"", b"{}", br#"{"tool_input": {}}"#] {
        assert!(
            run_raw(input).is_err(),
            "{} should be rejected",
            String::from_utf8_lossy(input)
        );
    }
}

#[test]
fn propagates_read_errors() {
    struct FailingReader;
    impl Read for FailingReader {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("simulated failure"))
        }
    }
    assert!(rm_to_trash::run(FailingReader, Vec::new()).is_err());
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
    for command in ["rm foo", "rm \"unterminated"] {
        let input = json!({ "tool_input": { "command": command } }).to_string();
        assert!(
            rm_to_trash::run(input.as_bytes(), FailingWriter).is_err(),
            "{command}"
        );
    }
}

#[test]
fn writes_single_line_json() {
    for tool_input in [
        json!({ "command": "rm foo" }),
        json!({ "command": "rm \"x" }),
    ] {
        let output = run_tool_input(tool_input);
        assert!(output.ends_with('\n'), "output should end with newline");
        let trimmed = output.trim_end_matches('\n');
        assert!(!trimmed.contains('\n'), "JSON body should be a single line");
    }
}

#[test]
fn writes_expected_structure() {
    let value = output_json("rm foo").expect("should be rewritten");
    let specific = &value["hookSpecificOutput"];
    assert_eq!(specific["hookEventName"], "PreToolUse");
    assert_eq!(specific["permissionDecision"], "allow");
    assert_eq!(specific["updatedInput"]["command"], "trash foo");
    let context = specific["additionalContext"]
        .as_str()
        .expect("additionalContext should be a string");
    assert!(
        context.contains("元: rm foo"),
        "context should contain original"
    );
    assert!(
        context.contains("後: trash foo"),
        "context should contain rewritten",
    );
}
