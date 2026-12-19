use crate::serialize::{ToolInput, mk_hook_output, mk_warning_output};
use serde::Serialize;
use std::io::Write;

/// ユーザへの警告を`writer`にJSONで書き込む。
pub fn write_warning<W: Write>(writer: W, message: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_warning_output(message))
}

/// 書き換わったコマンドを`writer`にJSONで書き込む。
///
/// `auto_approve`が`true`の場合だけ、書き換えた後のコマンドを確認なしで承認させる。
pub fn write_tool_input<W: Write>(
    writer: W,
    tool_input: ToolInput,
    original: &str,
    auto_approve: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_hook_output(tool_input, original, auto_approve))
}

/// `writer`にJSONを1行で書き込む。
fn write_json<W: Write, T: Serialize>(
    mut writer: W,
    output: &T,
) -> Result<(), Box<dyn std::error::Error>> {
    let json = serde_json::to_string(output)?;
    writeln!(writer, "{json}")?;
    Ok(())
}
