use crate::serialize::{ToolInput, mk_hook_output, mk_warning_output};
use serde::Serialize;
use std::io::{self, Write};

/// ユーザへの警告を標準出力にJSONで出力する。
pub fn output_warning(message: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(io::stdout().lock(), &mk_warning_output(message))
}

/// 書き換わったコマンドを標準出力にJSONで出力する。
///
/// `auto_approve`が`true`の場合だけ、書き換えた後のコマンドを確認なしで承認させる。
pub fn output_tool_input(
    tool_input: ToolInput,
    original: &str,
    auto_approve: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    write_tool_input(io::stdout().lock(), tool_input, original, auto_approve)
}

/// 任意の`Write`に書き換わったコマンドのJSONを書き込む。
fn write_tool_input<W: Write>(
    writer: W,
    tool_input: ToolInput,
    original: &str,
    auto_approve: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_hook_output(tool_input, original, auto_approve))
}

/// 任意の`Write`にJSONを1行で書き込む。
fn write_json<W: Write, T: Serialize>(
    mut writer: W,
    output: &T,
) -> Result<(), Box<dyn std::error::Error>> {
    let json = serde_json::to_string(output)?;
    writeln!(writer, "{json}")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn capture(tool_input: ToolInput, original: &str, auto_approve: bool) -> String {
        let mut buf = Vec::new();
        write_tool_input(&mut buf, tool_input, original, auto_approve)
            .expect("write should succeed");
        String::from_utf8(buf).expect("output should be utf-8")
    }

    #[test]
    fn writes_single_line_json() {
        let tool_input = ToolInput {
            command: "trash foo".to_string(),
            extra: serde_json::Map::new(),
        };
        let output = capture(tool_input, "rm foo", true);
        assert!(output.ends_with('\n'), "output should end with newline");
        let trimmed = output.trim_end_matches('\n');
        assert!(!trimmed.contains('\n'), "JSON body should be a single line",);
    }

    #[test]
    fn writes_expected_structure() {
        let tool_input = ToolInput {
            command: "trash foo".to_string(),
            extra: serde_json::Map::new(),
        };
        let output = capture(tool_input, "rm foo", true);
        let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
        let specific = &value["hookSpecificOutput"];
        assert_eq!(specific["hookEventName"], "PreToolUse");
        assert_eq!(specific["permissionDecision"], "allow");
        assert_eq!(specific["updatedInput"]["command"], "trash foo");
    }

    #[test]
    fn writes_without_permission_decision_when_not_auto_approved() {
        let tool_input = ToolInput {
            command: "cd foo && trash bar".to_string(),
            extra: serde_json::Map::new(),
        };
        let output = capture(tool_input, "cd foo && rm bar", false);
        let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
        let specific = &value["hookSpecificOutput"];
        assert_eq!(specific["hookEventName"], "PreToolUse");
        assert!(specific.get("permissionDecision").is_none());
        assert_eq!(specific["updatedInput"]["command"], "cd foo && trash bar");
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
        let tool_input = ToolInput {
            command: "trash foo".to_string(),
            extra: serde_json::Map::new(),
        };
        let result = write_tool_input(FailingWriter, tool_input, "rm foo", true);
        assert!(result.is_err());
    }
}
