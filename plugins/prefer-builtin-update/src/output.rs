use crate::serialize::{mk_deny_output, mk_warning_output};
use serde::Serialize;
use std::io::{self, Write};

/// 拒否の判断を標準出力にJSONで出力する。
pub fn output_deny(reason: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_deny(io::stdout().lock(), reason)
}

/// ユーザへの警告を標準出力にJSONで出力する。
pub fn output_warning(message: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(io::stdout().lock(), &mk_warning_output(message))
}

/// 任意の`Write`に拒否の判断のJSONを書き込む。
fn write_deny<W: Write>(writer: W, reason: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_deny_output(reason))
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

    fn capture(reason: &str) -> String {
        let mut buf = Vec::new();
        write_deny(&mut buf, reason).expect("write should succeed");
        String::from_utf8(buf).expect("output should be utf-8")
    }

    #[test]
    fn writes_single_line_json() {
        let output = capture("reason");
        assert!(output.ends_with('\n'), "output should end with newline");
        let trimmed = output.trim_end_matches('\n');
        assert!(!trimmed.contains('\n'), "JSON body should be a single line");
    }

    #[test]
    fn writes_expected_structure() {
        let output = capture("reason");
        let value: Value = serde_json::from_str(output.trim_end()).expect("valid JSON");
        let specific = &value["hookSpecificOutput"];
        assert_eq!(specific["hookEventName"], "PreToolUse");
        assert_eq!(specific["permissionDecision"], "deny");
        assert_eq!(specific["permissionDecisionReason"], "reason");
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
        let result = write_deny(FailingWriter, "reason");
        assert!(result.is_err());
    }
}
