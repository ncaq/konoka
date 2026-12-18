//! バイナリ全体のend-to-endテスト。
//!
//! フックとして実際に使われる、
//! 「stdinのJSON → stdoutのdeny JSONまたは無出力」という契約を、
//! ビルドされたバイナリを起動して検証する。

use std::io::Write;
use std::process::{Command, Stdio};

/// ビルド済みバイナリに標準入力を渡して実行し、出力と終了ステータスを返す。
fn run_with_stdin(input: &str) -> std::process::Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_prefer-builtin-update"))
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

/// 拒否を期待する入力を実行し、stdoutのJSONを返す。
fn deny_json(input: &str) -> serde_json::Value {
    let output = run_with_stdin(input);
    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).expect("stdout should be utf-8");
    serde_json::from_str(stdout.trim_end()).expect("stdout should be valid JSON")
}

/// 拒否を期待する入力を実行し、モデルに提示される拒否理由を返す。
fn deny_reason(input: &str) -> String {
    deny_json(input)["hookSpecificOutput"]["permissionDecisionReason"]
        .as_str()
        .expect("reason should be a string")
        .to_owned()
}

#[test]
fn denies_detected_command() {
    let value = deny_json(r#"{"tool_input": {"command": "sed -i s/a/b/ foo.txt"}}"#);
    let specific = &value["hookSpecificOutput"];
    assert_eq!(specific["hookEventName"], "PreToolUse");
    assert_eq!(specific["permissionDecision"], "deny");
}

// 拒否理由は、禁止文と、代わりに使う組み込みツールの案内だけで構成する。
// 理由の説明やスクリプトファイルの案内で長くならないように、
// 検出の種類ごとの全文を完全比較で固定する。

#[test]
fn denies_sed_without_file_output() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "sed -n 1,5p a.txt"}}"#),
        concat!(
            "Do not use sed or awk for any purpose. ",
            "Use the Read tool to view files. ",
            "Read the whole file or command output unless it is huge.",
        ),
    );
}

#[test]
fn denies_sed_in_place_editing() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "sed -i s/a/b/ foo.txt"}}"#),
        concat!(
            "Do not use sed or awk for any purpose. ",
            "Use the Edit tool to modify files.",
        ),
    );
}

#[test]
fn denies_awk_without_file_output() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "awk '{print $1}' a.txt"}}"#),
        concat!(
            "Do not use sed or awk for any purpose. ",
            "Use the Read tool to view files. ",
            "Read the whole file or command output unless it is huge.",
        ),
    );
}

#[test]
fn denies_awk_redirect() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "awk '{print $1}' a.txt > b.txt"}}"#),
        concat!(
            "Do not use sed or awk for any purpose. ",
            "Use the Edit tool to modify files.",
        ),
    );
}

#[test]
fn denies_in_place_editing() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "perl -pi -e s/a/b/ foo.txt"}}"#),
        concat!(
            "Do not edit files in place with `perl -i`. ",
            "Use the Edit tool to modify files.",
        ),
    );
}

#[test]
fn denies_grep_redirect() {
    assert_eq!(
        deny_reason(
            r#"{"tool_input": {"command": "grep -v x a.hs > /tmp/a.hs && cp /tmp/a.hs a.hs"}}"#,
        ),
        concat!(
            "Do not write `grep` output to files. ",
            "Use the Edit tool to modify files.",
        ),
    );
}

#[test]
fn denies_cat_heredoc_file_creation() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "cat > a.txt <<'EOF'\nhello\nEOF"}}"#),
        concat!(
            "Do not create files with heredocs. ",
            "Use the Write tool to create or fully rewrite files.",
        ),
    );
}

#[test]
fn denies_write_one_liner() {
    // ファイルへ書き込むインラインスクリプトは、
    // インラインスクリプトの禁止文より`Edit`ツールと`Write`ツールの案内を優先する。
    assert_eq!(
        deny_reason(
            r#"{"tool_input": {"command": "python3 -c \"open('a.txt', 'w').write('x')\""}}"#,
        ),
        concat!(
            "Do not write files with a `python3` one-liner. ",
            "Use the Edit tool to modify files. ",
            "Use the Write tool to create or fully rewrite files.",
        ),
    );
}

#[test]
fn denies_inline_script() {
    // インラインスクリプトは目的が分からないので、禁止文だけでツールは案内しない。
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "python3 -c \"print(1)\""}}"#),
        concat!(
            "Do not run inline scripts (`python3 -c`), ",
            "whether passed as an argument, a heredoc, or a pipe.",
        ),
    );
}

#[test]
fn denies_inline_script_from_stdin() {
    assert_eq!(
        deny_reason(r#"{"tool_input": {"command": "python3 - <<'EOF'\nprint(1)\nEOF"}}"#),
        concat!(
            "Do not run inline scripts (`python3` reading stdin), ",
            "whether passed as an argument, a heredoc, or a pipe.",
        ),
    );
}

#[test]
fn stays_silent_for_script_file_execution() {
    let output = run_with_stdin(r#"{"tool_input": {"command": "python3 script.py"}}"#);
    assert!(output.status.success());
    assert!(output.stdout.is_empty(), "stdout should be empty");
}

#[test]
fn stays_silent_for_undetected_command() {
    let output = run_with_stdin(r#"{"tool_input": {"command": "ls -la"}}"#);
    assert!(output.status.success());
    assert!(output.stdout.is_empty(), "stdout should be empty");
    // 警告などが紛れ込んで通常の承認フローを汚さないことも固定する。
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
