use crate::serialize::{mk_deny_output, mk_warning_output};
use serde::Serialize;
use std::io::Write;

/// 任意の`Write`に拒否の判断のJSONを書き込む。
pub fn write_deny<W: Write>(writer: W, reason: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_deny_output(reason))
}

/// 任意の`Write`にユーザへの警告のJSONを書き込む。
pub fn write_warning<W: Write>(writer: W, message: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_json(writer, &mk_warning_output(message))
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
