//! シェルのコマンド文字列の構文解析のテスト。
//!
//! 入れ子の中まで辿れたかは、中に書いた`sed 1p a`が拒否されるかで観測する。
//! 構文解析できなかったかは、警告が出るかで観測する。

mod common;

use common::*;

/// `command`のどこかにある`sed 1p a`まで辿れたことを確かめる。
fn assert_finds_sed(command: &str) {
    assert_eq!(
        check(command),
        sed_or_awk(false),
        "{command} should contain the nested command",
    );
}

/// `command`を構文解析できなかったことを確かめる。
fn assert_warns(command: &str) {
    assert!(warns(command), "{command} should not be parsed");
}

#[test]
fn removes_quotes_from_words() {
    // 引用符を外した単語でコマンド名やフラグを判定する。
    for command in [
        "\\sed 's/a b/c/' \"x y\" a\\ b 'it'\\''s'",
        "'s'e\"d\" 1p a",
        "s\\ed 1p a",
    ] {
        assert_finds_sed(command);
    }
    assert_eq!(check("sed \"-\"'i' s/a/b/ a"), sed_or_awk(true));
}

#[test]
fn keeps_shell_metacharacters_inside_quotes_in_words() {
    assert_eq!(check("grep 'a > b | sed; d' a.txt"), Outcome::Pass);
}

#[test]
fn splits_pipeline_into_stages() {
    assert_finds_sed("cat a.txt | grep x |& sed 1p a");
    assert_finds_sed("sed 1p a | grep x |& sort");
}

#[test]
fn splits_command_list_into_pipelines() {
    // `&&`や`||`や`;`や改行や`&`で区切った、どの位置のコマンドも辿る。
    let names = ["a", "b", "c", "d", "e", "f"];
    for index in 0..names.len() {
        let mut names = names;
        names[index] = "sed 1p a";
        let [a, b, c, d, e, f] = names;
        assert_finds_sed(&format!("{a} && {b} || {c}; {d}\n{e} & {f}"));
    }
    // 区切った後ろのコマンドのリダイレクトは、前のコマンドのパイプラインのものではない。
    for separator in ["&&", "||", ";", "\n", "&"] {
        let command = format!("grep -v x a.txt {separator} sort > b.txt");
        assert_eq!(check(&command), Outcome::Pass, "{command}");
    }
}

#[test]
fn joins_line_continuation() {
    assert_finds_sed("sed \\\n  1p a");
}

#[test]
fn excludes_assignments_from_words() {
    assert_finds_sed("LC_ALL=C sed 1p a");
}

#[test]
fn ignores_comment() {
    assert_eq!(check("ls # sed -i"), Outcome::Pass);
}

#[test]
fn records_redirect_of_each_stage() {
    // パイプラインの途中のコマンドのリダイレクトも、そのコマンドのもの。
    assert_eq!(
        check("grep -v x a.txt > b.txt | sort"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn records_heredoc_and_herestring() {
    for command in [
        "cat <<'EOF' > b.txt\nhello\nEOF",
        "cat <<EOF > b.txt\nhello\nEOF",
        "cat <<-EOF > b.txt\n\thello\n\tEOF",
        "cat <<< hello > b.txt",
    ] {
        assert_eq!(check(command), heredoc_file(), "{command}");
    }
}

#[test]
fn skips_heredoc_not_connected_to_stdin() {
    // 標準入力以外のファイル記述子へのヒアドキュメントは、catの入力ではない。
    assert_eq!(check("cat 3<<'EOF' > b.txt\nhello\nEOF"), Outcome::Pass);
    assert_eq!(check("cat 3<<< hello > b.txt"), Outcome::Pass);
}

#[test]
fn parses_command_after_heredoc_body() {
    // ヒアドキュメントの本文はコマンドではない。
    // 本文の`sed -i`をコマンドとみなせば、sedのin-place編集として拒否してしまう。
    assert_eq!(
        check("cat <<'EOF' > a.txt\nsed -i\nEOF\necho done"),
        heredoc_file(),
    );
    // 本文の後ろの行はコマンド。
    assert_finds_sed("cat <<'EOF'\nhello\nEOF\nsed 1p a");
}

#[test]
fn flattens_compound_commands() {
    for command in [
        "(sed 1p a)",
        "{ sed 1p a; }",
        "if sed 1p a; then :; fi",
        "if true; then sed 1p a; fi",
        "if false; then :; elif sed 1p a; then :; fi",
        "if false; then :; else sed 1p a; fi",
        "while sed 1p a; do :; done",
        "until false; do sed 1p a; done",
        "for f in x; do sed 1p a; done",
        "for ((i = 0; i < 1; i++)); do sed 1p a; done",
        "case x in x) sed 1p a ;; esac",
        "f() { sed 1p a; }",
        "function f { sed 1p a; }",
        "coproc sed 1p a",
        "time sed 1p a",
        "! sed 1p a",
    ] {
        assert_finds_sed(command);
    }
}

#[test]
fn flattens_command_substitutions() {
    for command in [
        "echo $(sed 1p a)",
        "echo \"$(sed 1p a)\"",
        "echo `sed 1p a`",
        "echo \"x $(echo \"y $(sed 1p a)\")\"",
        "x=$(sed 1p a)",
        "x=$(sed 1p a) echo",
        "$(sed 1p a)",
        "echo x > \"$(sed 1p a)\"",
        "cat <<< \"$(sed 1p a)\"",
        "cat <<EOF\n$(sed 1p a)\nEOF",
        "for f in $(sed 1p a); do :; done",
        "case $(sed 1p a) in x) : ;; esac",
        "[[ $(sed 1p a) == x ]]",
        "[[ -n x && ! ( -z $(sed 1p a) ) ]]",
    ] {
        assert_finds_sed(command);
    }
}

#[test]
fn flattens_command_substitutions_in_arithmetic() {
    for command in [
        "echo $(( $(sed 1p a) + 1 ))",
        "echo \"$(( `sed 1p a` + 1 ))\"",
        "(( x = $(sed 1p a) ))",
        "for (( i = $(sed 1p a); i < 1; i++ )); do :; done",
        "for (( i = 0; i < $(sed 1p a); i++ )); do :; done",
        "for (( i = 0; i < 1; i += $(sed 1p a) )); do :; done",
    ] {
        assert_finds_sed(command);
    }
}

#[test]
fn parses_arithmetic_without_command_substitution() {
    // 演算子に`>`や`&&`や括弧を含む算術式でも、解析エラーにはならない。
    assert_eq!(
        check("(( x > 3 && (y < 2) )) && echo $(( x << 2 | y ))"),
        Outcome::Pass,
    );
}

#[test]
fn skips_command_substitution_in_quoted_heredoc() {
    // 区切り文字を引用符で囲んだヒアドキュメントの本文は展開されない。
    assert_eq!(check("cat <<'EOF'\n$(sed 1p a)\nEOF"), Outcome::Pass);
}

#[test]
fn flattens_process_substitutions() {
    assert_finds_sed("diff <(sed 1p a) <(sort b | uniq) > c.txt");
    assert_finds_sed("diff a.txt <(sort b | sed 1p a)");
    assert_finds_sed("tee >(sed 1p a) < b.txt");
    // プロセス置換の中は別のパイプラインで、外側のリダイレクトはその出力先ではない。
    assert_eq!(check("diff <(grep -v x a | sort) b > c.txt"), Outcome::Pass);
}

#[test]
fn places_nested_pipelines_after_outer_pipeline() {
    // 検出は前のパイプラインから順に行うので、どちらを先に検出したかで並び順を観測する。
    // 外側のパイプラインは、中のコマンド置換のパイプラインより前に並ぶ。
    assert_eq!(
        check("grep -v x \"$(awk 1 a)\" > b.txt"),
        filter_output_to_file("grep"),
    );
    // コマンド置換のパイプラインは、外側の後ろに続くパイプラインより前に並ぶ。
    assert_eq!(
        check("echo \"$(grep -v x a > b.txt)\" && awk 1 c"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn flattens_command_strings() {
    for command in [
        "bash -c 'sed 1p a'",
        "sh -c \"sed 1p a\"",
        "bash -lc 'cd src && sed 1p a'",
        "/bin/bash -c 'sed 1p a'",
        "sudo sh -c 'sed 1p a'",
        "nix develop -c bash -c 'sed 1p a'",
        "nix-shell -p gnused --run 'sed 1p a'",
        "eval 'sed 1p a'",
        "watch -n 1 'sed 1p a'",
        "hyperfine --warmup 3 'sed 1p a'",
        "bash -c \"bash -c 'sed 1p a'\"",
    ] {
        assert_finds_sed(command);
    }
}

#[test]
fn drops_words_run_in_other_environment() {
    // リモートやコンテナの中で実行されるコマンドは、単語の並びから落として検査しない。
    for command in [
        "ssh host 'sed 1p a'",
        "ssh -p 22 host sed -i s/a/b/ f",
        "/usr/bin/ssh host bash -c 'sed 1p a'",
        "timeout 60 ssh host sed 1p a",
        "gh codespace ssh -c name -- 'sed 1p a'",
        "docker exec app sh -c 'sed 1p a'",
        "docker compose exec web sed -i s/a/b/ f",
        "podman exec -it app python3 -c 'print(1)'",
        "kubectl -n ns exec pod -- awk 1 f",
        "sudo docker exec app sed 1p a",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command}");
    }
}

#[test]
fn keeps_words_of_container_client_without_exec() {
    // `exec`以外のサブコマンドへの引数は落とさない。
    assert_eq!(check("docker build -t app sed -i ."), sed_or_awk(true));
    // `exec`という単語は、コンテナを扱うコマンドより後ろにある場合だけ境界になる。
    assert_finds_sed("exec sed 1p a");
}

#[test]
fn keeps_local_parts_of_command_run_in_other_environment() {
    // 二重引用符の中のコマンド置換は、手元のシェルが展開する。
    assert_finds_sed("ssh host \"echo $(sed 1p a)\"");
    // 一重引用符の中は展開されずに、そのままリモートへ渡る。
    assert_eq!(check("ssh host 'echo $(sed 1p a)'"), Outcome::Pass);
    // リダイレクトとパイプは手元のシェルのもの。
    assert_eq!(
        check("ssh host cat a.txt | grep x > b.txt"),
        filter_output_to_file("grep"),
    );
    assert_finds_sed("ssh host cat a.txt | sed 1p a");
}

#[test]
fn skips_quoted_argument_of_other_command() {
    // コマンド文字列を取らないコマンドの引数は、引用符の中にコマンドが書かれていても辿らない。
    assert_eq!(check("git commit -m 'sed 1p a'"), Outcome::Pass);
}

#[test]
fn skips_command_string_of_unlisted_runner_as_false_negative() {
    // コマンド文字列を取るコマンドを網羅はできないので、一覧に無いコマンドの引数は辿らない。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("su -c 'sed 1p a'"), Outcome::Pass);
}

#[test]
fn flattens_command_shaped_argument_as_false_positive() {
    // どの引数がコマンド文字列なのかは区別しないので、スクリプトへの引数も辿る。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("bash run.sh \"sed is slow\""), sed_or_awk(false));
}

#[test]
fn skips_command_substitution_in_parameter_expansion_as_false_negative() {
    // パラメータ展開の中のコマンド置換は辿らない。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("echo ${x:-$(sed 1p a)}"), Outcome::Pass);
}

#[test]
fn skips_argument_before_command_string_runner() {
    assert_eq!(check("echo 'sed 1p a' bash"), Outcome::Pass);
}

#[test]
fn ignores_unparsable_command_string_argument() {
    // コマンド文字列でない引数かもしれないので、解析できなくてもエラーにしない。
    assert_eq!(check("bash run.sh \"it's a (message\""), Outcome::Pass);
    // シェル以外は、どの引数がコマンド文字列なのかが分からない。
    assert_eq!(check("watch 'for f (*.txt) echo $f'"), Outcome::Pass);
    // `-c`の値より後ろの引数は、コマンド文字列への引数。
    assert_eq!(check("bash -c ls \"it's a (message\""), Outcome::Pass);
    assert_finds_sed("bash -c 'sed 1p a' \"it's a (message\"");
}

#[test]
fn reports_syntax_error_in_shell_command_string() {
    // シェルの`-c`の値は確実にコマンド文字列なので、解析できなければエラーにする。
    for command in [
        "zsh -c 'for f (*.txt) sed -i s/a/b/ $f'",
        "bash -lc 'if true; then'",
        "sudo sh -c 'echo \"unterminated'",
        // コマンド文字列の中のコマンド置換だけが解析できない場合も同じ。
        "bash -c 'echo \"$(if true; then)\"'",
    ] {
        assert_warns(command);
    }
}

#[test]
fn flattens_shell_command_string_without_whitespace() {
    // `-c`の値は、空白を含まなくてもコマンド文字列。
    assert_eq!(check("bash -c sed"), sed_or_awk(false));
}

#[test]
fn finds_shell_command_string_behind_other_runner() {
    // シェルより前にコマンド文字列を取る別のコマンドがあっても、`-c`の値は確実にコマンド文字列。
    assert_warns("watch -n1 bash -c 'if true; then'");
    assert_eq!(check("watch bash -c sed"), sed_or_awk(false));
}

#[test]
fn finds_shell_command_string_after_option_with_value() {
    // `-o pipefail`の`pipefail`はオプションの値で、スクリプトファイルではない。
    for command in [
        "bash -euo pipefail -c 'if true; then'",
        "bash -o pipefail -o errexit -c 'if true; then'",
        "bash +o posix -c 'if true; then'",
        "bash --norc -c 'if true; then'",
        "bash --rcfile x -c 'if true; then'",
        "bash --init-file x -c 'if true; then'",
    ] {
        assert_warns(command);
    }
}

#[test]
fn finds_shell_command_string_after_options_following_command_flag() {
    // シェルはオプションを全て読んでから、オプションでない最初の引数をコマンド文字列にする。
    // `-c`の直後の引数がコマンド文字列とは限らない。
    for command in [
        "bash -c -e 'if true; then'",
        "bash -c -o pipefail 'if true; then'",
        "sh -c -- 'if true; then'",
    ] {
        assert_warns(command);
    }
    // `-c`の後ろのオプションは、コマンド文字列として辿らない。
    assert_eq!(check("bash -c -e sed"), sed_or_awk(false));
}

#[test]
fn ignores_flag_of_script_run_by_shell() {
    // オプションでない最初の引数はスクリプトファイルで、それより後ろはスクリプトへの引数。
    // `-c`を含むフラグがあっても、シェルにコマンド文字列を渡してはいない。
    assert_eq!(check("bash deploy.sh -cfg \"it's a (x\""), Outcome::Pass);
    assert_eq!(check("bash -- run.sh -c \"it's a (x\""), Outcome::Pass);
    // スクリプトへの引数は、空白を含まなければ辿らない。
    assert_eq!(check("bash run.sh -c sed"), Outcome::Pass);
}

#[test]
fn parses_empty() {
    assert_eq!(check(""), Outcome::Pass);
    assert_eq!(check("  \n"), Outcome::Pass);
}

#[test]
fn reports_syntax_error() {
    for command in [
        "echo \"unterminated",
        "echo 'unterminated",
        "echo $(unterminated",
        "cat <<EOF\nno end",
        "if true; then",
        "echo )",
        "echo hi |",
    ] {
        assert_warns(command);
    }
}

#[test]
fn drops_every_pipeline_on_syntax_error() {
    // コマンド文字列全体が解析できなければ、解析できそうなコマンドも検査できない。
    assert_warns("sed 1p a; if true; then");
    assert_warns("sed 1p a && echo )");
}

#[test]
fn reports_syntax_error_for_zsh_only_syntax() {
    for command in ["cat =(sort a.txt)", "for f (*.txt) echo $f"] {
        assert_warns(command);
    }
}

#[test]
fn keeps_outer_pipelines_when_command_substitution_is_unparsable() {
    // コマンド置換の中だけが解析できない場合も、外側のコマンドは検査できるように残す。
    assert_finds_sed("sed 1p \"$(if true; then)\"");
    // 外側から何も検出しなければ、検査できなかった部分があることを警告する。
    assert_warns("echo \"$(if true; then)\"");
}
