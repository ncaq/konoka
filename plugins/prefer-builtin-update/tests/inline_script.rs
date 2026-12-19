//! インラインスクリプトの即座実行の検出のテスト。

mod common;

use common::*;

#[test]
fn detects_python_command_flag() {
    // 理由文に載る処理系の名前とフラグを完全比較で固定する。
    assert_eq!(
        check("python3 -c \"print(open('config.json').read())\""),
        inline_script("python3", "-c"),
    );
}

#[test]
fn detects_every_python_name() {
    // Pythonは`python3.12`のようなバージョン付きの名前でも呼ばれる。
    for name in [
        "python",
        "python3",
        "python3.12",
        "pypy",
        "pypy3",
        "ipython",
        "ipython3",
    ] {
        let command = format!("{name} -c 'print(1)'");
        assert_eq!(
            check(&command),
            inline_script(name, "-c"),
            "command {name} should be detected",
        );
    }
}

#[test]
fn skips_names_only_starting_with_interpreter_name() {
    // 処理系の名前で始まるだけの別のコマンドは処理系ではない。
    for command in [
        "python3Packages -c 'print(1)'",
        "pythonw -c 'print(1)'",
        "nodemon -e 'console.log(1)'",
        "rubocop -e 'puts 1'",
        "perldoc -e 'print 1'",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn detects_python_with_path_prefix() {
    // パス付きでも理由文にはコマンド名本体だけが載る。
    assert_eq!(
        check("/usr/bin/python3 -c 'print(1)'"),
        inline_script("python3", "-c"),
    );
}

#[test]
fn detects_python_combined_flags() {
    assert_eq!(
        check("python3 -Ic 'print(1)'"),
        inline_script("python3", "-c")
    );
    assert_eq!(
        check("python3 -uBc 'print(1)'"),
        inline_script("python3", "-c")
    );
}

#[test]
fn detects_python_code_attached_to_flag() {
    assert_eq!(
        check("python3 -c'print(1)'"),
        inline_script("python3", "-c")
    );
}

#[test]
fn detects_python_after_other_flags() {
    assert_eq!(
        check("python3 -u -B -c 'print(1)'"),
        inline_script("python3", "-c")
    );
}

#[test]
fn detects_python_after_flags_with_values() {
    for command in [
        "python3 -W ignore -c 'print(1)'",
        "python3 -Wignore -X dev -c 'print(1)'",
        "python3 -X importtime -c 'import json'",
    ] {
        assert_eq!(
            check(command),
            inline_script("python3", "-c"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_python_in_compound_command() {
    assert_eq!(
        check("cd src && python3 -c 'print(1)'"),
        inline_script("python3", "-c"),
    );
}

#[test]
fn detects_python_in_pipeline() {
    let command = concat!(
        "curl -s https://example.com/a.json ",
        "| python3 -c 'import json,sys; print(json.load(sys.stdin))'",
    );
    assert_eq!(check(command), inline_script("python3", "-c"));
}

#[test]
fn detects_python_in_command_substitution() {
    for command in [
        "x=$(python3 -c 'print(1)')",
        "echo \"$(python3 -c 'print(1)')\"",
        "echo $(( $(python3 -c 'print(1)') + 1 ))",
    ] {
        assert_eq!(
            check(command),
            inline_script("python3", "-c"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_python_behind_wrapper_command() {
    for (name, command) in [
        ("python3", "timeout 10 python3 -c 'print(1)'"),
        ("python", "uv run python -c 'print(1)'"),
        (
            "python",
            "uv run --with requests python -c 'import requests'",
        ),
        ("python", "poetry run python -c 'print(1)'"),
        ("python3", "env PYTHONPATH=src python3 -c 'print(1)'"),
        ("python3", "PYTHONPATH=src python3 -c 'print(1)'"),
        ("python3", "sudo -u root python3 -c 'print(1)'"),
        ("python", "nix develop -c python -c 'print(1)'"),
        (
            "python3",
            "nix shell nixpkgs#python3 -c python3 -c 'print(1)'",
        ),
        (
            "python3",
            "nix shell nixpkgs#python3 --command python3 -c 'print(1)'",
        ),
    ] {
        assert_eq!(
            check(command),
            inline_script(name, "-c"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_python_with_quoted_name() {
    assert_eq!(
        check("'python3' -c 'print(1)'"),
        inline_script("python3", "-c")
    );
    assert_eq!(
        check("\\python3 -c 'print(1)'"),
        inline_script("python3", "-c")
    );
}

#[test]
fn detects_python_inside_command_string() {
    // シェルへ渡すコマンド文字列は、引用符の中でも実行されるコマンドとして検査する。
    for command in [
        "bash -c \"python3 -c 'print(1)'\"",
        "nix-shell -p python3 --run \"python3 -c 'print(1)'\"",
        "sudo sh -c \"python3 -c 'print(1)'\"",
    ] {
        assert_eq!(
            check(command),
            inline_script("python3", "-c"),
            "{command} should be detected",
        );
    }
    assert_eq!(
        check("bash -c \"echo 'print(1)' | python3\""),
        stdin_script("python3"),
    );
}

#[test]
fn skips_python_run_in_other_environment() {
    // リモートやコンテナの中では、スクリプトファイルを組み込みのツールで書き出せない。
    for command in [
        "ssh host 'python3 -c \"print(1)\"'",
        "ssh host python3 -c 'print(1)'",
        "echo 'print(1)' | ssh host python3",
        "docker exec app python -c 'print(1)'",
        "docker exec app sh -c \"python3 -c 'print(1)'\"",
        "kubectl exec -i pod -- python3 - <<'EOF'\nprint(1)\nEOF",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn detects_python_flake_reference() {
    // flakeの参照でも理由文には属性名だけが載る。
    assert_eq!(
        check("nix run nixpkgs#python3 -- -c 'print(1)'"),
        inline_script("python3", "-c"),
    );
    // 属性名に付くバージョンは無視して処理系を判定する。
    assert_eq!(
        check("nix run nixpkgs#python313 -- -c 'print(1)'"),
        inline_script("python313", "-c"),
    );
    assert_eq!(
        check("nix run --impure nixpkgs#python3 -- -Ic 'print(1)'"),
        inline_script("python3", "-c"),
    );
}

#[test]
fn detects_python_after_line_continuation() {
    assert_eq!(
        check("python3 \\\n  -c 'print(1)'"),
        inline_script("python3", "-c")
    );
}

#[test]
fn detects_python_explicit_stdin() {
    for command in [
        "python3 - <<'EOF'\nprint(1)\nEOF",
        "echo 'print(1)' | python3 -",
        "python3 - arg <<'EOF'\nprint(1)\nEOF",
    ] {
        assert_eq!(
            check(command),
            stdin_script("python3"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_python_heredoc() {
    for command in [
        "python3 <<'EOF'\nprint(1)\nEOF",
        "python3 <<EOF\nprint(1)\nEOF",
        "python3 -u <<-EOF\n\tprint(1)\nEOF",
    ] {
        assert_eq!(
            check(command),
            stdin_script("python3"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_python_herestring() {
    assert_eq!(check("python3 <<< 'print(1)'"), stdin_script("python3"));
}

#[test]
fn detects_python_heredoc_behind_wrapper_command() {
    for (name, command) in [
        ("python", "uv run python <<'EOF'\nprint(1)\nEOF"),
        ("python3", "timeout 10 python3 <<'EOF'\nprint(1)\nEOF"),
        ("python3", "nix run nixpkgs#python3 <<'EOF'\nprint(1)\nEOF"),
    ] {
        assert_eq!(
            check(command),
            stdin_script(name),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_python_piped_script() {
    for command in [
        "echo 'print(1)' | python3",
        "echo 'print(1)' |& python3",
        "printf 'print(1)\\n' | python3 -u",
        // 変数代入を前置きしても、パイプの後ろのコマンドのコマンド名は処理系。
        "echo 'print(1)' | PYTHONPATH=src python3",
    ] {
        assert_eq!(
            check(command),
            stdin_script("python3"),
            "{command} should be detected",
        );
    }
}

#[test]
fn skips_piped_script_behind_wrapper_command_as_false_negative() {
    // パイプの判定は処理系がコマンド名である場合しか見ないので、
    // 別のコマンド越しの処理系へパイプで渡された本文は見逃す。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    for command in [
        "echo 'print(1)' | uv run python",
        "echo 'print(1)' | timeout 5 python3",
        "echo 'print(1)' | nix run nixpkgs#python3",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn detects_node_eval() {
    assert_eq!(
        check("node -e 'console.log(1)'"),
        inline_script("node", "-e")
    );
    assert_eq!(
        check("node --eval 'console.log(1)'"),
        inline_script("node", "--eval"),
    );
    assert_eq!(
        check("node --eval='console.log(1)'"),
        inline_script("node", "--eval"),
    );
}

#[test]
fn detects_node_print() {
    assert_eq!(
        check("node -p 'process.version'"),
        inline_script("node", "-p")
    );
    assert_eq!(
        check("node --print 'process.version'"),
        inline_script("node", "--print"),
    );
    assert_eq!(
        check("node -pe 'process.version'"),
        inline_script("node", "-p")
    );
}

#[test]
fn detects_node_after_flags_with_values() {
    for command in [
        "node -r ./setup.js -e 'console.log(1)'",
        "node --require ./setup.js -e 'console.log(1)'",
        "node --input-type=module -e 'console.log(1)'",
    ] {
        assert_eq!(
            check(command),
            inline_script("node", "-e"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_node_heredoc() {
    for command in [
        "node <<'EOF'\nconsole.log(1)\nEOF",
        "node --input-type=module <<'EOF'\nconsole.log(1)\nEOF",
    ] {
        assert_eq!(
            check(command),
            stdin_script("node"),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_every_javascript_runtime() {
    for name in ["node", "nodejs", "bun", "tsx", "ts-node"] {
        let command = format!("{name} -e 'console.log(1)'");
        assert_eq!(
            check(&command),
            inline_script(name, "-e"),
            "command {name} should be detected",
        );
    }
}

#[test]
fn detects_node_flake_reference_with_version() {
    assert_eq!(
        check("nix run nixpkgs#nodejs_22 -- -e 'console.log(1)'"),
        inline_script("nodejs_22", "-e"),
    );
}

#[test]
fn detects_deno_eval() {
    assert_eq!(
        check("deno eval 'console.log(1)'"),
        inline_script("deno", "eval")
    );
}

#[test]
fn detects_deno_eval_after_global_flag() {
    // サブコマンドの前に置かれたフラグは読み飛ばす。
    assert_eq!(
        check("deno -q eval 'console.log(1)'"),
        inline_script("deno", "eval")
    );
}

#[test]
fn skips_deno_stdin_script_as_false_negative() {
    // Denoは`deno eval`だけを検出するので標準入力で渡された本文は見逃す。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("echo 'console.log(1)' | deno"), Outcome::Pass);
    assert_eq!(
        check("deno run - <<'EOF'\nconsole.log(1)\nEOF"),
        Outcome::Pass
    );
}

#[test]
fn detects_ruby_eval() {
    for command in [
        "ruby -e 'puts 1'",
        "ruby -ne 'print if /x/' a.txt",
        "ruby -rjson -e 'puts 1'",
        "ruby -r json -e 'puts 1'",
    ] {
        assert_eq!(
            check(command),
            inline_script("ruby", "-e"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_perl_eval() {
    assert_eq!(check("perl -e 'print 1'"), inline_script("perl", "-e"));
    assert_eq!(check("perl -E 'say 1'"), inline_script("perl", "-E"));
    for command in [
        "perl -ne 'print if /x/' a.txt",
        "perl -lane 'print $F[0]' a.txt",
        "perl -MJSON::PP -e 'print 1'",
        "perl -0777 -ne 'print' a.txt",
    ] {
        assert_eq!(
            check(command),
            inline_script("perl", "-e"),
            "{command} should be detected",
        );
    }
}

/// 処理系のコマンドラインの文法と、それを使う代表的なコマンド名。
struct Syntax {
    name: &'static str,
    /// スクリプトの本文を取る短いフラグの文字と、理由文に載る表記。
    inline_short: &'static [(char, &'static str)],
    /// スクリプトの本文を取る長いフラグ。
    inline_long: &'static [&'static str],
    /// 値を取る短いフラグ。値は直後に繋げても次の単語に分けても書ける。
    value_short: &'static str,
    /// 値を直後に繋げて書く短いフラグ。
    attached_short: &'static str,
    /// 値を次の単語に取る長いフラグ。
    value_long: &'static [&'static str],
}

impl Syntax {
    /// 本文を取るフラグのうち代表として使うもの。
    fn inline_flag(&self) -> &'static str {
        self.inline_short[0].1
    }
}

const SYNTAXES: [Syntax; 4] = [
    Syntax {
        name: "python3",
        inline_short: &[('c', "-c")],
        inline_long: &[],
        value_short: "WX",
        attached_short: "",
        value_long: &["--check-hash-based-pycs"],
    },
    Syntax {
        name: "node",
        inline_short: &[('e', "-e"), ('p', "-p")],
        inline_long: &["--eval", "--print"],
        value_short: "rC",
        attached_short: "",
        value_long: &[
            "--require",
            "--import",
            "--loader",
            "--experimental-loader",
            "--conditions",
            "--env-file",
            "--preload",
            "--cwd",
            "--tsconfig",
            "--project",
        ],
    },
    Syntax {
        name: "ruby",
        inline_short: &[('e', "-e")],
        inline_long: &[],
        value_short: "rICE",
        attached_short: "FKTWx0",
        value_long: &[],
    },
    Syntax {
        name: "perl",
        inline_short: &[('e', "-e"), ('E', "-E")],
        inline_long: &[],
        value_short: "I",
        attached_short: "MmFxidDVC",
        value_long: &[],
    },
];

#[test]
fn detects_inline_flag_after_every_short_flag_with_value() {
    // 値がスクリプトファイルと取り違えられると後ろの本文を取るフラグを見逃す。
    for syntax in SYNTAXES {
        let inline = syntax.inline_flag();
        for flag in syntax.value_short.chars() {
            for command in [
                format!("{} -{flag} value {inline} 'x'", syntax.name),
                format!("{} -{flag}value {inline} 'x'", syntax.name),
            ] {
                assert_eq!(
                    check(&command),
                    inline_script(syntax.name, inline),
                    "{command} should be detected",
                );
            }
        }
    }
}

#[test]
fn detects_inline_flag_after_every_short_flag_with_attached_value() {
    // 直後に繋げた値の中の文字を本文を取るフラグなどと取り違えない。
    for syntax in SYNTAXES {
        let inline = syntax.inline_flag();
        // `perl -i`はin-place編集として先に拒否されるので、
        // インラインスクリプトの検出までは届かない。
        for flag in syntax.attached_short.chars().filter(|flag| *flag != 'i') {
            let command = format!("{} -{flag}value {inline} 'x'", syntax.name);
            assert_eq!(
                check(&command),
                inline_script(syntax.name, inline),
                "{command} should be detected",
            );
        }
    }
}

#[test]
fn skips_inline_flag_letter_inside_attached_value() {
    // 値の中に本文を取るフラグと同じ文字があっても本文を取るフラグとはみなさない。
    for syntax in SYNTAXES {
        let flags = syntax
            .value_short
            .chars()
            .chain(syntax.attached_short.chars());
        for flag in flags {
            for (letter, _) in syntax.inline_short {
                let command = format!("{} -{flag}{letter} script", syntax.name);
                assert!(
                    !is_inline_script_denial(&check(&command)),
                    "{command} should be skipped",
                );
            }
        }
    }
}

#[test]
fn detects_inline_flag_after_every_long_flag_with_value() {
    for syntax in SYNTAXES {
        let inline = syntax.inline_flag();
        for flag in syntax.value_long {
            for command in [
                format!("{} {flag} value {inline} 'x'", syntax.name),
                format!("{} {flag}=value {inline} 'x'", syntax.name),
            ] {
                assert_eq!(
                    check(&command),
                    inline_script(syntax.name, inline),
                    "{command} should be detected",
                );
            }
        }
    }
}

#[test]
fn skips_script_after_every_long_flag_with_attached_value() {
    // `=`で値を繋げた場合は次の単語を値として読み飛ばさない。
    // 読み飛ばすとスクリプトファイルを見落として後ろのスクリプトへの引数を誤検知する。
    for syntax in SYNTAXES {
        let inline = syntax.inline_flag();
        for flag in syntax.value_long {
            let command = format!("{} {flag}=value script {inline} x", syntax.name);
            assert_eq!(
                check(&command),
                Outcome::Pass,
                "{command} should be skipped"
            );
        }
    }
}

#[test]
fn detects_every_inline_flag() {
    for syntax in SYNTAXES {
        for (letter, flag) in syntax.inline_short {
            let command = format!("{} -{letter} 'x'", syntax.name);
            assert_eq!(check(&command), inline_script(syntax.name, flag));
        }
        for flag in syntax.inline_long {
            let command = format!("{} {flag} 'x'", syntax.name);
            assert_eq!(check(&command), inline_script(syntax.name, flag));
        }
    }
}

#[test]
fn skips_python_script_execution() {
    for command in [
        "python3 script.py",
        "python3 -u script.py",
        "uv run python script.py",
        "nix run nixpkgs#python3 -- script.py",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_flag_of_python_script() {
    // スクリプトファイルより後ろはスクリプトへの引数。
    for command in [
        "python3 script.py -c config.toml",
        "python3 -W ignore script.py -c config.toml",
        "python3 script.py -",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_python_module_execution() {
    for command in [
        "python3 -m pytest",
        // モジュールより後ろはモジュールへの引数。
        "python3 -m pytest -c pytest.ini",
        "python3 -um pytest -c pytest.ini",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_python_script_reading_piped_data() {
    // スクリプトファイルやモジュールがあれば標準入力はデータ。
    for command in [
        "cat a.json | python3 -m json.tool",
        "cat a.json | python3 script.py",
        "python3 script.py <<'EOF'\ndata\nEOF",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_python_version() {
    assert_eq!(check("python3 --version"), Outcome::Pass);
    assert_eq!(check("python3 -V"), Outcome::Pass);
}

#[test]
fn skips_python_script_from_file_redirect() {
    assert_eq!(check("python3 < script.py"), Outcome::Pass);
}

#[test]
fn skips_interpreter_name_as_argument() {
    for command in [
        "which python3",
        "command -v python3",
        "nix build .#python3",
        "nix shell nixpkgs#python3 nixpkgs#jq -c jq . a.json",
        "ls /usr/bin/python3",
        "grep -rn python src/",
        "rg -c python",
        // パイプの後ろのコマンドの引数は、標準入力から本文を読む処理系ではない。
        "git log --oneline | grep python",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_interpreter_name_after_pipe_inside_quotes() {
    // 引用符の中の`|`はパイプではなく検索パターン。
    assert_eq!(check("rg \"node|python|ruby\" src/"), Outcome::Pass);
    assert_eq!(check("rg 'node|python|ruby' src/"), Outcome::Pass);
}

#[test]
fn skips_interpreter_name_after_or_operator() {
    assert_eq!(check("test -x venv/bin/python || python3"), Outcome::Pass);
}

#[test]
fn skips_node_script_execution() {
    for command in [
        "node build.js",
        "node --require ./setup.js build.js -e production",
        "node --version",
        "bun install -p",
        "bun run build",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_deno_script_execution() {
    assert_eq!(check("deno run -A main.ts"), Outcome::Pass);
    assert_eq!(check("deno --version"), Outcome::Pass);
}

#[test]
fn skips_ruby_and_perl_script_execution() {
    for command in [
        "ruby script.rb -e production",
        "perl script.pl -e production",
        "perl -v",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
    // `-Ilib`はインラインスクリプトではないが、
    // `i`を含む結合フラグとしてin-place編集の誤検知に当たる。
    // READMEの「位置づけと限界」で許容と明記した挙動。
    assert_eq!(check("ruby -Ilib script.rb"), in_place_edit("ruby"));
    assert_eq!(check("perl -Ilib script.pl"), in_place_edit("perl"));
}

#[test]
fn detects_stdin_script_after_option_terminator() {
    // `--`の後ろにスクリプトファイルが無ければ標準入力から本文を読む。
    for command in [
        "python3 -- <<'EOF'\nprint(1)\nEOF",
        "echo 'print(1)' | python3 --",
        "python3 -- - <<'EOF'\nprint(1)\nEOF",
    ] {
        assert_eq!(
            check(command),
            stdin_script("python3"),
            "{command} should be detected",
        );
    }
}

#[test]
fn skips_script_after_option_terminator() {
    // `--`の後ろの単語はスクリプトファイルで、それより後ろはスクリプトへの引数。
    for command in [
        "node -- script.js -e x",
        "python3 -- script.py -c config.toml",
        "cat a.json | python3 -- script.py",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_shell_command_string() {
    // シェル自身の`-c`は対象外。
    assert_eq!(check("bash -c 'ls -la'"), Outcome::Pass);
}

#[test]
fn skips_command_on_next_line() {
    // 改行より後ろは別のコマンド。
    assert_eq!(check("which python3\nrg -c foo src/"), Outcome::Pass);
}

#[test]
fn skips_interpreter_name_in_message() {
    // 引用符の中の文章は1つの引数で、処理系の起動ではない。
    assert_eq!(
        check("git commit -m \"reject python3 -c one-liners\""),
        Outcome::Pass
    );
    assert_eq!(check("echo 'a; python3 -c x'"), Outcome::Pass);
}

#[test]
fn detects_flag_after_search_word_as_false_positive() {
    // 処理系の名前を検索語にして後ろへフラグを書くと誤検知として検出される。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("rg python -c"), inline_script("python", "-c"));
}

#[test]
fn skips_unrelated_command() {
    assert_eq!(check("ls -la"), Outcome::Pass);
}

#[test]
fn skips_empty() {
    assert_eq!(check(""), Outcome::Pass);
}
