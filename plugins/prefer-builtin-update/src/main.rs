//! `PreToolUse`フックでBashツールに渡されたファイル書き換えコマンドを検出し、
//! 組み込みの`Read`ツールや`Edit`ツールや`Write`ツールへ誘導するために拒否します。
//! インラインスクリプトの即座実行も検出して拒否します。
//!
//! 検出対象外のケースは無言で終了し、
//! Claude Code側の通常の承認フローへ委ねます。
//! コマンドを構文解析できなかった場合は、
//! 検査できなかったことをユーザに警告したうえで通常の承認フローへ委ねます。
//!
//! このモジュールはI/Oモジュールを呼び出しdetectへ橋渡しするエントリポイント。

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
use crate::output::{output_deny, output_warning};
use crate::shell::Script;

/// コマンドを構文解析できなかった時にユーザに見せる警告文。
fn parse_warning(error: &str) -> String {
    format!(
        "prefer-builtin-update could not parse this Bash command, so it was not checked: {error}"
    )
}

/// 標準入力からデータを読み込んで、
/// ファイル書き換えかインラインスクリプトの即座実行を検出した場合は、
/// 標準出力に拒否のJSONを出力します。
/// 何も検出せず、コマンドに構文解析できない部分があった場合は、
/// 標準出力に警告のJSONを出力します。
/// それ以外の何もする必要がない場合は何も出力せずに終了します。
/// 異常なことが発生した場合はパニックしてエラーメッセージを出力します。
fn main() {
    // 入力を読み込んでデコードする。
    let hook_input = read_hook_input().expect("failed to read and decode input");
    let command = &hook_input.tool_input.command;
    let script = Script::parse(command);
    // 検出ロジックを動かす。
    // ファイルを書き換えるインラインスクリプトは両方に当たるので、
    // 代わりに使うツールを案内できるファイル書き換えの検出を優先する。
    let denial = detect(command, &script).or_else(|| detect_inline_script(&script));
    if let Some(denial) = denial {
        // 拒否の判断を出力する。
        output_deny(&denial.reason()).expect("failed to output deny decision");
    } else if let Some(error) = &script.parse_error {
        // 解析できた部分から何も検出しなかっただけで、検査できていない部分がある。
        output_warning(&parse_warning(error)).expect("failed to output warning");
    }
    // 検出対象外のケースは無言で終了する。
}
