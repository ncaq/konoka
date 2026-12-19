//! `PreToolUse`フックでBashツールに渡されたファイル書き換えコマンドを検出し、
//! 組み込みの`Read`ツールや`Edit`ツールや`Write`ツールへ誘導するために拒否します。
//! インラインスクリプトの即座実行も検出して拒否します。
//!
//! 検出対象外のケースは何も出力せず、
//! Claude Code側の通常の承認フローへ委ねます。
//! コマンドを構文解析できなかった場合は、
//! 検査できなかったことをユーザに警告したうえで通常の承認フローへ委ねます。
//!
//! このモジュールはI/Oモジュールを呼び出しdetectへ橋渡しする。

mod command;
mod denial;
mod detect;
mod inline_script;
mod input;
mod interpreter;
mod output;
mod serialize;
mod shell;

use crate::detect::detect;
use crate::inline_script::detect_inline_script;
use crate::input::read_hook_input;
use crate::output::{write_deny, write_warning};
use crate::shell::Script;
use std::io::{Read, Write};

/// コマンドを構文解析できなかった時にユーザに見せる警告文。
fn parse_warning(error: &str) -> String {
    format!(
        "prefer-builtin-update could not parse this Bash command, so it was not checked: {error}"
    )
}

/// `reader`からフックの入力を読み込んで、
/// ファイル書き換えかインラインスクリプトの即座実行を検出した場合は、
/// `writer`に拒否のJSONを書き込みます。
/// 何も検出せず、コマンドに構文解析できない部分があった場合は、
/// `writer`に警告のJSONを書き込みます。
/// それ以外の何もする必要がない場合は何も書き込みません。
/// 入力を読み込めないかデコードできない場合と、出力を書き込めない場合はエラーを返します。
pub fn run<R: Read, W: Write>(reader: R, writer: W) -> Result<(), Box<dyn std::error::Error>> {
    // 入力を読み込んでデコードする。
    let hook_input = read_hook_input(reader)?;
    let command = &hook_input.tool_input.command;
    let script = Script::parse(command);
    // 検出ロジックを動かす。
    // ファイルを書き換えるインラインスクリプトは両方に当たるので、
    // 代わりに使うツールを案内できるファイル書き換えの検出を優先する。
    let denial = detect(command, &script).or_else(|| detect_inline_script(&script));
    if let Some(denial) = denial {
        // 拒否の判断を出力する。
        write_deny(writer, &denial.reason())?;
    } else if let Some(error) = &script.parse_error {
        // 解析できた部分から何も検出しなかっただけで、検査できていない部分がある。
        write_warning(writer, &parse_warning(error))?;
    }
    // 検出対象外のケースは何も出力しない。
    Ok(())
}
