//! 統合テストで共有する、公開API`run`を呼び出して判断を取り出すヘルパ。
//!
//! テストファイルごとに別のクレートとしてビルドされ、
//! 使わないヘルパがあるテストファイルもあるので、未使用の警告を抑える。
#![allow(dead_code)]

/// フックが下した判断。
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// 拒否した。中身はモデルに提示する拒否理由。
    Deny(String),
    /// 検査できなかったことをユーザに警告した。中身は警告文。
    Warn(String),
    /// 何も出力せずに通常の承認フローへ委ねた。
    Pass,
}

/// フックの入力のJSONを`run`に渡して、書き込まれた出力を返す。
pub fn run_raw(input: &str) -> Result<String, Box<dyn std::error::Error>> {
    let mut output = Vec::new();
    prefer_builtin_update::run(input.as_bytes(), &mut output)?;
    Ok(String::from_utf8(output).expect("output should be utf-8"))
}

/// コマンド文字列をBashツールの入力として`run`に渡す。
pub fn run_command(command: &str) -> String {
    let input = serde_json::json!({ "tool_input": { "command": command } }).to_string();
    run_raw(&input).expect("run should succeed")
}

/// コマンド文字列に対するフックの判断を返す。
pub fn check(command: &str) -> Outcome {
    let output = run_command(command);
    if output.is_empty() {
        return Outcome::Pass;
    }
    let value: serde_json::Value =
        serde_json::from_str(output.trim_end()).expect("output should be valid JSON");
    if let Some(message) = value.get("systemMessage") {
        return Outcome::Warn(
            message
                .as_str()
                .expect("systemMessage should be a string")
                .to_owned(),
        );
    }
    let specific = &value["hookSpecificOutput"];
    assert_eq!(specific["hookEventName"], "PreToolUse");
    assert_eq!(specific["permissionDecision"], "deny");
    Outcome::Deny(
        specific["permissionDecisionReason"]
            .as_str()
            .expect("reason should be a string")
            .to_owned(),
    )
}

/// 構文解析できなかったことを警告したか。
pub fn warns(command: &str) -> bool {
    match check(command) {
        Outcome::Warn(message) => {
            assert!(
                message.starts_with(concat!(
                    "prefer-builtin-update could not parse this Bash command, ",
                    "so it was not checked: ",
                )),
                "unexpected message: {message}",
            );
            true
        }
        _ => false,
    }
}

const READ_GUIDANCE: &str = concat!(
    "Use the Read tool to view files. ",
    "Read the whole file or command output unless it is huge.",
);
const EDIT_GUIDANCE: &str = "Use the Edit tool to modify files.";
const WRITE_GUIDANCE: &str = "Use the Write tool to create or fully rewrite files.";

/// sedやawkの使用の拒否。
///
/// `writes_file`はin-place編集やリダイレクトでファイルへ書き込むか。
pub fn sed_or_awk(writes_file: bool) -> Outcome {
    let guidance = if writes_file {
        EDIT_GUIDANCE
    } else {
        READ_GUIDANCE
    };
    Outcome::Deny(format!("Do not use sed or awk for any purpose. {guidance}"))
}

/// `perl -i`のようなin-place編集の拒否。
pub fn in_place_edit(command: &str) -> Outcome {
    Outcome::Deny(format!(
        "Do not edit files in place with `{command} -i`. {EDIT_GUIDANCE}"
    ))
}

/// grepなどの出力のファイルへの書き込みの拒否。
pub fn filter_output_to_file(command: &str) -> Outcome {
    Outcome::Deny(format!(
        "Do not write `{command}` output to files. {EDIT_GUIDANCE}"
    ))
}

/// catとヒアドキュメントによるファイルの作成の拒否。
pub fn heredoc_file() -> Outcome {
    Outcome::Deny(format!(
        "Do not create files with heredocs. {WRITE_GUIDANCE}"
    ))
}

/// スクリプト処理系のワンライナーによるファイルへの書き込みの拒否。
pub fn write_one_liner(command: &str) -> Outcome {
    Outcome::Deny(format!(
        "Do not write files with a `{command}` one-liner. {EDIT_GUIDANCE} {WRITE_GUIDANCE}"
    ))
}

fn inline_script_prohibition(matched: &str) -> Outcome {
    Outcome::Deny(format!(
        "Do not run inline scripts ({matched}), {}",
        "whether passed as an argument, a heredoc, or a pipe.",
    ))
}

/// スクリプトの本文を引数で渡すインラインスクリプトの拒否。
pub fn inline_script(command: &str, flag: &str) -> Outcome {
    inline_script_prohibition(&format!("`{command} {flag}`"))
}

/// スクリプトの本文を標準入力で渡すインラインスクリプトの拒否。
pub fn stdin_script(command: &str) -> Outcome {
    inline_script_prohibition(&format!("`{command}` reading stdin"))
}

/// インラインスクリプトとしての拒否か。
pub fn is_inline_script_denial(outcome: &Outcome) -> bool {
    matches!(outcome, Outcome::Deny(reason) if reason.starts_with("Do not run inline scripts "))
}
