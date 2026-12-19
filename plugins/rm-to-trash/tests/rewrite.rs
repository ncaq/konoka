//! どの`rm`をどう`trash`へ書き換えるか、または書き換えないかの検証。

mod common;

use common::{rewrite, warning};

#[test]
fn rewrites_single_file() {
    assert_eq!(rewrite("rm foo.txt").as_deref(), Some("trash foo.txt"));
}

#[test]
fn rewrites_multiple_files() {
    assert_eq!(
        rewrite("rm a.txt b.txt").as_deref(),
        Some("trash a.txt b.txt"),
    );
}

#[test]
fn rewrites_rm_inside_compound_command() {
    assert_eq!(
        rewrite("cd foo && rm bar").as_deref(),
        Some("cd foo && trash bar"),
    );
}

#[test]
fn rewrites_all_occurrences() {
    assert_eq!(rewrite("rm a; rm b").as_deref(), Some("trash a; trash b"));
}

#[test]
fn rewrite_groups_of_commands() {
    assert_eq!(rewrite("{ rm a; }").as_deref(), Some("{ trash a; }"));
    assert_eq!(rewrite("(rm a)").as_deref(), Some("(trash a)"));
}

#[test]
fn rewrites_rm_inside_control_structure() {
    assert_eq!(
        rewrite("for f in *.o; do rm \"$f\"; done").as_deref(),
        Some("for f in *.o; do trash \"$f\"; done"),
    );
    assert_eq!(
        rewrite("if [ -e a ]; then rm a; fi").as_deref(),
        Some("if [ -e a ]; then trash a; fi"),
    );
}

#[test]
fn rewrites_pipe() {
    assert_eq!(rewrite("ls | rm foo").as_deref(), Some("ls | trash foo"));
}

#[test]
fn rewrites_replace() {
    assert_eq!(rewrite("echo $(rm a)").as_deref(), Some("echo $(trash a)"));
    assert_eq!(
        rewrite("echo \"x $(rm a) y\" `rm b`").as_deref(),
        Some("echo \"x $(trash a) y\" `trash b`"),
    );
    assert_eq!(
        rewrite("diff <(rm a) b").as_deref(),
        Some("diff <(trash a) b")
    );
}

#[test]
fn rewrites_rm_on_each_line() {
    assert_eq!(
        rewrite("rm a\nrm b \\\n  c").as_deref(),
        Some("trash a\ntrash b \\\n  c"),
    );
}

#[test]
fn rewrites_rm_after_assignment() {
    assert_eq!(
        rewrite("FOO=bar rm foo").as_deref(),
        Some("FOO=bar trash foo")
    );
}

#[test]
fn rewrites_rm_after_multibyte_characters() {
    // 前に多バイト文字があっても、文字の位置を取り違えずに置き換える。
    assert_eq!(
        rewrite("rm 日本語.txt && rm b").as_deref(),
        Some("trash 日本語.txt && trash b"),
    );
}

#[test]
fn keeps_everything_but_rm_unchanged() {
    assert_eq!(
        rewrite("  rm   -rf\t'a  b'  \"$HOME/c\"  # rm d").as_deref(),
        Some("  trash   -rf\t'a  b'  \"$HOME/c\"  # rm d"),
    );
}

#[test]
fn skips_empty() {
    assert!(rewrite("").is_none());
}

#[test]
fn rewrites_rm_with_compatible_short_flag() {
    assert_eq!(
        rewrite("rm -rf /tmp/foo").as_deref(),
        Some("trash -rf /tmp/foo"),
    );
}

#[test]
fn rewrites_rm_with_compatible_long_flag() {
    assert_eq!(
        rewrite("rm --recursive foo").as_deref(),
        Some("trash --recursive foo"),
    );
}

#[test]
fn rewrites_rm_with_every_compatible_flag() {
    // trash-cliがrm互換のために受理するフラグの一覧。
    for flag in [
        "-r",
        "-R",
        "-f",
        "-d",
        "-i",
        "-v",
        "--recursive",
        "--force",
        "--interactive",
        "--verbose",
        "--directory",
    ] {
        let command = format!("rm {flag} foo");
        let expected = format!("trash {flag} foo");
        assert_eq!(rewrite(&command), Some(expected), "{command}");
    }
}

#[test]
fn rewrites_compound_with_compatible_flag() {
    assert_eq!(
        rewrite("rm a && rm -rf b").as_deref(),
        Some("trash a && trash -rf b"),
    );
}

#[test]
fn rewrites_combined_short_flags() {
    assert_eq!(rewrite("rm -rfv foo").as_deref(), Some("trash -rfv foo"));
}

#[test]
fn rewrites_with_end_of_options() {
    assert_eq!(
        rewrite("rm -rf -- -foo").as_deref(),
        Some("trash -rf -- -foo"),
    );
}

#[test]
fn rewrites_flag_after_operand() {
    assert_eq!(rewrite("rm foo -rf").as_deref(), Some("trash foo -rf"));
}

#[test]
fn skips_incompatible_flag_before_end_of_options() {
    assert!(rewrite("rm -I -- foo").is_none());
}

#[test]
fn skips_rm_with_incompatible_short_flag() {
    assert!(rewrite("rm -I foo").is_none());
}

#[test]
fn skips_rm_with_quoted_incompatible_flag() {
    // 引用符で囲んでも`rm`に渡る引数は同じ。
    assert!(rewrite("rm \"-I\" foo").is_none());
}

#[test]
fn skips_rm_with_incompatible_long_flag() {
    for command in [
        "rm -rf --one-file-system /",
        "rm --no-preserve-root -rf /",
        "rm --interactive=always foo",
        // 互換の長いフラグでも、値を付けると受理されない。
        "rm --recursive=foo bar",
        // rmの`--dir`はtrashが受理しない。
        "rm --dir empty",
    ] {
        assert!(rewrite(command).is_none(), "{command}");
    }
}

#[test]
fn skips_mixed_compatible_and_incompatible_flags() {
    assert!(rewrite("rm -r -I foo").is_none());
}

#[test]
fn skips_combined_short_flag_with_incompatible_char() {
    assert!(rewrite("rm -rI foo").is_none());
}

#[test]
fn skips_compound_when_one_has_incompatible_flag() {
    // 書き換えても`rm`が残るので、他の`rm`も書き換えない。
    assert!(rewrite("rm -rf a && rm -I b").is_none());
}

#[test]
fn does_not_misdetect_flag_of_other_command() {
    assert_eq!(
        rewrite("rm a | grep -I x").as_deref(),
        Some("trash a | grep -I x"),
    );
    // 改行より後ろは別のコマンド。
    assert_eq!(
        rewrite("rm a\ngrep -I x b").as_deref(),
        Some("trash a\ngrep -I x b"),
    );
}

#[test]
fn does_not_read_redirect_target_as_flag() {
    // リダイレクトの対象は`rm`への引数ではない。
    assert_eq!(rewrite("rm a > -I").as_deref(), Some("trash a > -I"));
    assert_eq!(
        rewrite("FOO=bar rm a > out.txt 2>&1").as_deref(),
        Some("FOO=bar trash a > out.txt 2>&1"),
    );
}

#[test]
fn skips_git_rm() {
    for command in [
        "git rm foo",
        "git rm -rf foo",
        "git -C path rm foo",
        "git --no-pager rm foo",
    ] {
        assert!(rewrite(command).is_none(), "{command}");
    }
}

#[test]
fn skips_rmdir() {
    assert!(rewrite("rmdir empty").is_none());
}

#[test]
fn skips_word_containing_rm() {
    assert!(rewrite("npm install rm-utility").is_none());
}

#[test]
fn skips_unrelated_command() {
    assert!(rewrite("ls foo").is_none());
}

#[test]
fn rewrites_rm_next_to_git_rm() {
    // `git rm`の`rm`はgitのサブコマンドで、隣の`rm`の書き換えを妨げない。
    assert_eq!(
        rewrite("git rm foo && rm bar").as_deref(),
        Some("git rm foo && trash bar"),
    );
}

#[test]
fn skips_rm_as_argument_of_other_command() {
    for command in [
        "docker rm -f app",
        "npm rm lodash",
        "aws s3 rm s3://bucket/key",
        "echo rm",
        "man rm",
        "which rm",
        "command -v rm",
        "grep -rn rm src/",
        "sudo docker rm app",
    ] {
        assert!(rewrite(command).is_none(), "{command} should be skipped");
    }
}

#[test]
fn rewrites_rm_next_to_rm_as_argument() {
    assert_eq!(
        rewrite("rm -rf dist && docker rm -f app").as_deref(),
        Some("trash -rf dist && docker rm -f app"),
    );
    // 引数の`rm`はファイル名。
    assert_eq!(rewrite("rm rm").as_deref(), Some("trash rm"));
}

#[test]
fn skips_rm_with_quotes_or_path() {
    // `\rm`や`/bin/rm`は、別名や関数を避けて`rm`を実行する明示的な書き方。
    for command in ["'rm' a", "\"rm\" a", "\\rm a", "/bin/rm a"] {
        assert!(rewrite(command).is_none(), "{command} should be skipped");
    }
}

#[test]
fn rewrites_rm_with_quoted_argument() {
    assert_eq!(
        rewrite("rm \"a b\" 'c'").as_deref(),
        Some("trash \"a b\" 'c'")
    );
}

#[test]
fn rewrites_sudo_rm() {
    assert_eq!(rewrite("sudo rm foo").as_deref(), Some("sudo trash foo"));
    assert_eq!(
        rewrite("sudo -u root rm foo").as_deref(),
        Some("sudo -u root trash foo"),
    );
    assert_eq!(
        rewrite("sudo -E -- rm foo").as_deref(),
        Some("sudo -E -- trash foo"),
    );
}

#[test]
fn rewrites_xargs_rm() {
    assert_eq!(
        rewrite("ls | xargs rm").as_deref(),
        Some("ls | xargs trash"),
    );
    assert_eq!(
        rewrite("ls | xargs -n 1 rm -f").as_deref(),
        Some("ls | xargs -n 1 trash -f"),
    );
    assert_eq!(
        rewrite("ls | xargs -0 -I{} rm {}").as_deref(),
        Some("ls | xargs -0 -I{} trash {}"),
    );
}

#[test]
fn rewrites_timeout_rm() {
    assert_eq!(
        rewrite("timeout 5 rm foo").as_deref(),
        Some("timeout 5 trash foo"),
    );
    assert_eq!(
        rewrite("timeout -s KILL 5 rm foo").as_deref(),
        Some("timeout -s KILL 5 trash foo"),
    );
}

/// 引数として受け取った別のコマンドを実行するコマンド。
struct Wrapper {
    name: &'static str,
    /// 値を次の単語に取るオプション。
    value_options: &'static [&'static str],
    /// 付けると、後ろの引数をコマンドとして実行しなくなるオプション。
    no_command_options: &'static [&'static str],
    /// 実行するコマンドより前に取る、オプション以外の引数の数。
    operands: usize,
}

/// 書き換えの対象として辿るラッパーの一覧。
#[rustfmt::skip]
const WRAPPERS: [Wrapper; 7] = [
    Wrapper {
        name: "sudo",
        value_options: &[
            "-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt",
            "-C", "--close-from", "-D", "--chdir", "-R", "--chroot",
            "-T", "--command-timeout", "-r", "--role", "-t", "--type", "-U", "--other-user",
        ],
        no_command_options: &["-e", "--edit", "-l", "--list"],
        operands: 0,
    },
    Wrapper {
        name: "doas",
        value_options: &["-u"],
        no_command_options: &["-C"],
        operands: 0,
    },
    Wrapper {
        name: "env",
        value_options: &["-u", "--unset", "-C", "--chdir"],
        no_command_options: &[],
        operands: 0,
    },
    Wrapper {
        name: "xargs",
        value_options: &[
            "-I", "-n", "--max-args", "-P", "--max-procs", "-L", "--max-lines",
            "-s", "--max-chars", "-d", "--delimiter", "-a", "--arg-file", "-E",
        ],
        no_command_options: &[],
        operands: 0,
    },
    Wrapper {
        name: "timeout",
        value_options: &["-s", "--signal", "-k", "--kill-after"],
        no_command_options: &[],
        operands: 1,
    },
    Wrapper {
        name: "nice",
        value_options: &["-n", "--adjustment"],
        no_command_options: &[],
        operands: 0,
    },
    Wrapper { name: "nohup", value_options: &[], no_command_options: &[], operands: 0 },
];

#[test]
fn rewrites_rm_behind_every_wrapper() {
    for wrapper in WRAPPERS {
        let operands = "1 ".repeat(wrapper.operands);
        let command = format!("{} {operands}rm foo", wrapper.name);
        let expected = format!("{} {operands}trash foo", wrapper.name);
        assert_eq!(rewrite(&command), Some(expected), "{command}");
        // 値を取るオプションの値を、実行するコマンドと取り違えない。
        for option in wrapper.value_options {
            let command = format!("{} {option} value {operands}rm foo", wrapper.name);
            let expected = format!("{} {option} value {operands}trash foo", wrapper.name);
            assert_eq!(rewrite(&command), Some(expected), "{command}");
        }
        // コマンドを実行しないオプションが付いていれば、後ろの`rm`は実行されない。
        for option in wrapper.no_command_options {
            let command = format!("{} {option} {operands}rm foo", wrapper.name);
            assert_eq!(rewrite(&command), None, "{command}");
        }
    }
}

#[test]
fn rewrites_rm_behind_nested_wrappers() {
    assert_eq!(
        rewrite("sudo env FOO=1 timeout 5 rm foo").as_deref(),
        Some("sudo env FOO=1 timeout 5 trash foo"),
    );
    assert_eq!(
        rewrite("/usr/bin/sudo rm foo").as_deref(),
        Some("/usr/bin/sudo trash foo"),
    );
}

#[test]
fn skips_wrapper_with_incompatible_flag() {
    assert!(rewrite("sudo rm -I foo").is_none());
    // ラッパーへのオプションは`rm`のフラグではない。
    assert_eq!(
        rewrite("sudo -H rm foo").as_deref(),
        Some("sudo -H trash foo"),
    );
}

#[test]
fn skips_wrapper_without_command() {
    assert!(rewrite("ls | xargs").is_none());
    assert!(rewrite("sudo -u rm").is_none());
    assert!(rewrite("timeout rm").is_none());
}

#[test]
fn skips_wrapper_option_that_runs_no_command() {
    // `sudo -e`はファイルの編集で、`sudo -l`は権限の表示。
    // `doas -C`は設定の検査。どれも後ろの`rm`を実行しない。
    for command in [
        "sudo -e rm",
        "sudo --edit rm",
        "sudo -l rm foo",
        "sudo --list rm foo",
        "sudo -u root -e rm",
        "sudo -ne rm",
        "sudo -nl rm foo",
        "sudo -eu root rm",
        "doas -C /etc/doas.conf rm foo",
        "env sudo -e rm",
    ] {
        assert!(rewrite(command).is_none(), "{command}");
    }
    // 実行されない`rm`は引数と同じ扱いなので、同じコマンドの他の`rm`は書き換える。
    assert_eq!(
        rewrite("sudo -l rm; rm a").as_deref(),
        Some("sudo -l rm; trash a"),
    );
}

#[test]
fn reads_combined_short_options_of_wrapper() {
    // 結合した短いオプションの最後が値を取るなら、次の単語はその値。
    assert_eq!(
        rewrite("sudo -Hu root rm foo").as_deref(),
        Some("sudo -Hu root trash foo"),
    );
    assert_eq!(
        rewrite("ls | xargs -tn 1 rm").as_deref(),
        Some("ls | xargs -tn 1 trash"),
    );
    // 値を取るオプションの後ろに文字が続いていれば、それが値。
    assert_eq!(
        rewrite("sudo -uroot rm foo").as_deref(),
        Some("sudo -uroot trash foo"),
    );
    assert_eq!(
        rewrite("ls | xargs -n1 rm").as_deref(),
        Some("ls | xargs -n1 trash"),
    );
    // `-ul`の`l`はユーザ名で、権限を表示するオプションではない。
    assert_eq!(
        rewrite("sudo -ul rm foo").as_deref(),
        Some("sudo -ul trash foo"),
    );
    // `-u`の値として書かれた`-e`も、編集のオプションではない。
    assert_eq!(
        rewrite("sudo -u -e rm foo").as_deref(),
        Some("sudo -u -e trash foo"),
    );
}

#[test]
fn rewrites_find_exec_rm() {
    assert_eq!(
        rewrite("find . -name '*.o' -exec rm {} \\;").as_deref(),
        Some("find . -name '*.o' -exec trash {} \\;"),
    );
    assert_eq!(
        rewrite("find . -name '*.o' -exec rm -f {} + -print").as_deref(),
        Some("find . -name '*.o' -exec trash -f {} + -print"),
    );
    assert_eq!(
        rewrite("sudo find . -execdir rm {} \\;").as_deref(),
        Some("sudo find . -execdir trash {} \\;"),
    );
    assert_eq!(
        rewrite("fd -e o -x rm").as_deref(),
        Some("fd -e o -x trash")
    );
}

#[test]
fn rewrites_rm_behind_every_exec_option() {
    // 後ろに実行するコマンドを取るオプションと、それを持つコマンドの一覧。
    for (command, options) in [
        ("find", &["-exec", "-execdir", "-ok", "-okdir"][..]),
        ("fd", &["-x", "--exec", "-X", "--exec-batch"]),
    ] {
        for option in options {
            let source = format!("{command} . {option} rm {{}} +");
            let expected = format!("{command} . {option} trash {{}} +");
            assert_eq!(rewrite(&source), Some(expected), "{source}");
        }
    }
}

#[test]
fn skips_find_exec_rm_with_incompatible_flag() {
    assert!(rewrite("find . -exec rm -I {} \\;").is_none());
}

#[test]
fn skips_find_exec_of_other_command() {
    assert!(rewrite("find . -exec docker rm {} \\;").is_none());
    // `-exec`を持たないコマンドの引数は、実行されるコマンドではない。
    assert!(rewrite("echo -exec rm").is_none());
}

#[test]
fn skips_exec_option_inside_executed_command() {
    // `-exec`で実行されるコマンドの引数に書かれた`-exec`は、`find`のオプションではない。
    // 後ろの`rm`は`echo`の引数。
    assert!(rewrite("find . -exec echo -exec rm {} \\;").is_none());
    assert!(rewrite("find . -exec echo -exec rm {} +").is_none());
    assert!(rewrite("fd -x echo -x rm a").is_none());
    assert!(rewrite("fd -X echo --exec rm").is_none());
}

#[test]
fn rewrites_rm_of_every_exec_option() {
    // コマンドの終わりの後ろは`find`の式に戻るので、次の`-exec`も探す。
    assert_eq!(
        rewrite("find . -exec echo {} \\; -exec rm {} \\;").as_deref(),
        Some("find . -exec echo {} \\; -exec trash {} \\;"),
    );
    assert_eq!(
        rewrite("find . -exec rm {} \\; -o -exec rm -f {} + -print").as_deref(),
        Some("find . -exec trash {} \\; -o -exec trash -f {} + -print"),
    );
    // 互換性のないフラグは、その`-exec`のコマンドの中だけを見る。
    assert_eq!(
        rewrite("find . -exec rm {} \\; -exec ls -I x {} \\;").as_deref(),
        Some("find . -exec trash {} \\; -exec ls -I x {} \\;"),
    );
}

#[test]
fn reads_exec_option_among_wrapper_options_as_argument() {
    // ラッパーへのオプションの位置に書かれた`-exec`も、`-exec`で実行されるコマンドへの引数。
    // `find`のオプションとして読むと、2つの`-exec`が同じ`rm`に行き着いてしまう。
    assert_eq!(
        rewrite("find . -exec env -exec rm {} \\;").as_deref(),
        Some("find . -exec env -exec trash {} \\;"),
    );
    assert_eq!(
        rewrite("fd -x nohup -x rm a").as_deref(),
        Some("fd -x nohup -x trash a"),
    );
    assert_eq!(
        rewrite("rm a; find . -exec env -exec rm {} \\; ; rm b").as_deref(),
        Some("trash a; find . -exec env -exec trash {} \\; ; trash b"),
    );
}

#[test]
fn skips_rm_at_unknown_position() {
    // 入れ子のバッククォートの中は位置を特定できないので、他の`rm`も書き換えない。
    assert!(rewrite("rm a; echo `echo \\`rm b\\``").is_none());
    // 算術式のコマンドの中も位置を特定できない。
    assert!(rewrite("rm a; (( $(rm b) ))").is_none());
}

#[test]
fn skips_rm_in_subscript_with_single_quote() {
    // 添字の中の`'$(rm a)'`は、通常の配列なら実行されて、連想配列なら実行されない。
    // 書き換えも、他の`rm`だけの書き換えもしない。
    for command in [
        "echo ${x['$(rm a)']}",
        "echo \"${x['$(rm a)']#y}\"",
        "rm b; echo \"${x['$(rm a)']#y}\"",
        "rm b; echo ${x['$(rm a)']}",
    ] {
        assert!(rewrite(command).is_none(), "{command}");
    }
}

#[test]
fn skips_rm_in_assignment_subscript_with_single_quote() {
    // 代入の添字の中の`'$(rm a)'`も、通常の配列なら実行される。
    // 他の`rm`だけを書き換えることはしない。
    for command in [
        "x['$(rm a)']=1; rm b",
        "rm b; declare x['$(rm a)']=1",
        "rm b; readonly x['$(rm a)']=1",
        "rm b; local -a x['$(rm a)']=1",
        "rm b; x+=(['$(rm a)']=1)",
    ] {
        assert!(rewrite(command).is_none(), "{command}");
    }
    // `'`に囲まれていなければ、どちらの配列でも実行されるので書き換える。
    assert_eq!(
        rewrite("x[$(rm a)]=1; rm b").as_deref(),
        Some("x[$(trash a)]=1; trash b"),
    );
    // 添字の無い代入は、今まで通り他の`rm`の書き換えを妨げない。
    assert_eq!(
        rewrite("x='rm a'; y=(1 2); rm b").as_deref(),
        Some("x='rm a'; y=(1 2); trash b"),
    );
}

#[test]
fn rewrites_rm_in_subscript_and_substring() {
    assert_eq!(
        rewrite("rm b; echo \"${x[$(rm a)]#y}\"").as_deref(),
        Some("trash b; echo \"${x[$(trash a)]#y}\""),
    );
    assert_eq!(
        rewrite("echo ${x:'$(rm a)'}").as_deref(),
        Some("echo ${x:'$(trash a)'}"),
    );
}

#[test]
fn rewrites_rm_inside_parameter_expansion_and_arithmetic() {
    assert_eq!(
        rewrite("echo ${x:-$(rm a)}").as_deref(),
        Some("echo ${x:-$(trash a)}"),
    );
    assert_eq!(
        rewrite("rm a; echo \"${x:-$(rm b)}\"").as_deref(),
        Some("trash a; echo \"${x:-$(trash b)}\""),
    );
    assert_eq!(
        rewrite("echo $(( $(rm a | wc -l) + 1 ))").as_deref(),
        Some("echo $(( $(trash a | wc -l) + 1 ))"),
    );
}

#[test]
fn does_not_leave_rm_inside_expanded_heredoc_body() {
    // 展開されるヒアドキュメントの本文の中のコマンド置換は実行される。
    // 外側の`rm`だけを書き換えて、本文の中の`rm`を残すことはしない。
    for command in [
        "rm a; cat <<EOF\n$(rm b)\nEOF",
        "rm a; cat <<-EOF\n\t$(rm b)\n\tEOF",
    ] {
        let rewritten = rewrite(command);
        assert!(
            rewritten.as_ref().is_none_or(|r| !r.contains("rm b")),
            "{command} should not be partially rewritten: {rewritten:?}",
        );
    }
}

#[test]
fn skips_unparsable_command() {
    assert!(rewrite("rm \"unterminated").is_none());
    // zshは受け付けるが、bashの文法では`{`の後ろに空白が要る。
    assert!(rewrite("{rm a;}").is_none());
}

#[test]
fn skips_partially_unparsable_command() {
    // 外側は解析できても、解析できない部分に書き換えられない`rm`が残っているかもしれない。
    for command in [
        // コマンド置換の中がzshの構文。
        "rm a; echo \"$(for f (*.txt) rm $f)\"",
        "rm a; echo `{rm b;}`",
        "rm \"$(if true; then)\"",
    ] {
        assert!(warning(command).is_some(), "{command}");
        assert!(rewrite(command).is_none(), "{command}");
    }
}
