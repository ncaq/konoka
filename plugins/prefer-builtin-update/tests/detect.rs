//! ファイル書き換えコマンドの検出のテスト。

mod common;

use common::*;

#[test]
fn detects_sed_inplace() {
    // sedはコマンドごと拒否するので、
    // in-place編集はsedによるファイルへの書き込みとして検出する。
    assert_eq!(check("sed -i 's/foo/bar/' src/main.rs"), sed_or_awk(true));
}

#[test]
fn detects_sed_inplace_with_backup_suffix() {
    assert_eq!(
        check("sed -i.bak 's/foo/bar/' src/main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_inplace_combined_flags() {
    assert_eq!(
        check("sed -ri 's/foo(x)/bar\\1/' src/main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_inplace_long_flag() {
    assert_eq!(
        check("sed --in-place 's/foo/bar/' src/main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_inplace_long_flag_with_suffix() {
    assert_eq!(
        check("sed --in-place=.bak 's/foo/bar/' src/main.rs"),
        sed_or_awk(true),
    );
}

#[test]
fn detects_sed_inplace_in_compound_command() {
    assert_eq!(
        check("cd src && sed -i 's/foo/bar/' main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_inplace_with_path_prefix() {
    assert_eq!(
        check("/usr/bin/sed -i 's/foo/bar/' main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_inplace_after_option_value() {
    assert_eq!(
        check("sudo -u root sed -i 's/foo/bar/' main.rs"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_inplace_behind_unknown_wrapper() {
    // 知らないコマンド越しではコマンド名の位置と判定できないが、
    // in-place編集のフラグがあれば検出する。
    assert_eq!(
        check("ionice -c 3 sed -i 's/foo/bar/' main.rs"),
        sed_or_awk(true)
    );
    assert_eq!(
        check("ionice -c 3 perl -pi -e 's/foo/bar/' main.rs"),
        in_place_edit("perl"),
    );
}

#[test]
fn skips_read_only_rejected_command_behind_unknown_wrapper_as_false_negative() {
    // 知らないコマンド越しの読み取り専用のsedは、コマンド名の位置と判定できないので見逃す。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("ionice -c 3 sed -n 1p main.rs"), Outcome::Pass);
}

#[test]
fn detects_inplace_of_rejected_command_variant() {
    // sedとawkの別名のin-place編集もファイルへの書き込みとして検出する。
    for command in [
        "gsed -i 's/foo/bar/' main.rs",
        "gawk -i inplace '{ print }' main.rs",
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(true),
            "{command} should be detected as writing files",
        );
    }
}

#[test]
fn detects_sed_inplace_flag_after_script_with_separator() {
    // 引用符の中の`;`ではコマンドの終わりとみなさず、後ろのフラグまで見る。
    assert_eq!(check("sed -e 's/a/b/;s/c/d/' -i a.txt"), sed_or_awk(true));
}

#[test]
fn detects_awk_inplace_flag_after_script_with_braces() {
    assert_eq!(check("gawk '{ print }' -i inplace a.txt"), sed_or_awk(true));
}

#[test]
fn detects_perl_inplace_flag_after_script_with_separator() {
    assert_eq!(
        check("perl -pe 's/a/b/; s/c/d/' -i a.txt"),
        in_place_edit("perl")
    );
}

#[test]
fn detects_sed_inplace_after_line_continuation() {
    // 行末の`\`による行の継続は跨いでフラグを探す。
    assert_eq!(check("sed \\\n  -i 's/a/b/' a.txt"), sed_or_awk(true));
}

#[test]
fn detects_perl_inplace() {
    // 理由文に載るコマンド名の取り違えが起きないことを完全比較で固定する。
    assert_eq!(
        check("perl -i -pe 's/foo/bar/' README.md"),
        in_place_edit("perl")
    );
}

#[test]
fn detects_perl_inplace_combined_flags() {
    assert_eq!(
        check("perl -pi -e 's/foo/bar/' README.md"),
        in_place_edit("perl")
    );
}

#[test]
fn detects_ruby_inplace() {
    assert_eq!(
        check("ruby -i -pe 'gsub(/foo/, \"bar\")' README.md"),
        in_place_edit("ruby"),
    );
}

#[test]
fn detects_inplace_with_path_prefix() {
    // パス付きでも理由文にはコマンド名本体だけが載る。
    assert_eq!(
        check("/usr/bin/perl -i -pe 's/foo/bar/' README.md"),
        in_place_edit("perl"),
    );
}

#[test]
fn detects_python_open_write() {
    let command = concat!(
        "python3 -c \"content = open('config.json').read().replace('a', 'b'); ",
        "open('config.json', 'w').write(content)\"",
    );
    assert_eq!(check(command), write_one_liner("python3"));
}

#[test]
fn detects_python_open_write_with_nested_call() {
    assert_eq!(
        check("python3 -c \"open(os.path.expanduser('~/a'), 'w').write(x)\""),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_python_open_write_without_closing_paren() {
    assert_eq!(
        check("python3 -c \"f = open('a.txt', 'w'\""),
        write_one_liner("python3")
    );
}

#[test]
fn detects_perl_open_append_mode() {
    assert_eq!(
        check("perl -e 'open($fh, \">>\", \"a.txt\"); print $fh \"x\"'"),
        write_one_liner("perl"),
    );
}

#[test]
fn detects_python_open_exclusive_create_mode() {
    assert_eq!(
        check("python3 -c \"open('out.txt', 'x').write('data')\""),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_python_open_reversed_binary_update_mode() {
    assert_eq!(
        check("python3 -c \"open('a.bin', 'rb+').write(b'x')\""),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_python_pathlib_write() {
    assert_eq!(
        check("python3 -c 'from pathlib import Path; Path(\"a.txt\").write_text(\"x\")'"),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_python_heredoc_write() {
    assert_eq!(
        check("python3 <<EOF\nwith open('a.txt', 'w') as f:\n    f.write('x')\nEOF"),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_python_versioned_binary() {
    assert_eq!(
        check("python3.12 -c \"open('a.txt', 'w').write('x')\""),
        write_one_liner("python3.12"),
    );
}

#[test]
fn detects_node_write_file() {
    assert_eq!(
        check("node -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'"),
        write_one_liner("node"),
    );
}

#[test]
fn detects_write_one_liner_of_every_interpreter() {
    // インラインスクリプトの検出対象の処理系は、
    // 書き込みを含むワンライナーでも同じように検出する。
    for (name, command) in [
        ("pypy3", "pypy3 -c \"open('a.txt', 'w').write('x')\""),
        ("ipython", "ipython -c \"open('a.txt', 'w').write('x')\""),
        (
            "nodejs",
            "nodejs -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
        ),
        (
            "bun",
            "bun -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
        ),
        (
            "tsx",
            "tsx -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
        ),
        (
            "ts-node",
            "ts-node -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
        ),
        (
            "deno",
            "deno eval 'Deno.writeFileSync(\"a.txt\", new Uint8Array())'",
        ),
    ] {
        assert_eq!(
            check(command),
            write_one_liner(name),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_ruby_file_write() {
    assert_eq!(
        check("ruby -e 'File.write(\"a.txt\", \"x\")'"),
        write_one_liner("ruby")
    );
}

#[test]
fn detects_perl_open_write() {
    assert_eq!(
        check("perl -e 'open(my $fh, \">\", \"a.txt\"); print $fh \"x\"'"),
        write_one_liner("perl"),
    );
}

#[test]
fn detects_every_write_call_pattern() {
    for pattern in [
        "write_text(",
        "write_bytes(",
        "writeFile",
        "appendFile",
        "createWriteStream",
        "File.write",
        "File.binwrite",
        "IO.write",
        "IO.binwrite",
    ] {
        let command = format!("python3 -c \"{pattern}\"");
        assert_eq!(
            check(&command),
            write_one_liner("python3"),
            "pattern {pattern} should be detected",
        );
    }
}

#[test]
fn detects_every_write_open_pattern() {
    #[rustfmt::skip]
    let patterns = [
        "'w'", "'a'", "'x'", "'wb'", "'ab'", "'xb'", "'wt'", "'at'", "'xt'",
        "'w+'", "'a+'", "'x+'", "'r+'", "'w+b'", "'a+b'", "'x+b'", "'r+b'",
        "'rb+'", "'wb+'", "'ab+'", "'xb+'",
        "\"w\"", "\"a\"", "\"x\"", "\"wb\"", "\"ab\"", "\"xb\"", "\"wt\"", "\"at\"", "\"xt\"",
        "\"w+\"", "\"a+\"", "\"x+\"", "\"r+\"", "\"w+b\"", "\"a+b\"", "\"x+b\"", "\"r+b\"",
        "\"rb+\"", "\"wb+\"", "\"ab+\"", "\"xb+\"",
        "'>", "\">",
    ];
    for pattern in patterns {
        // シェルの文法として正しくなるように、パターンが含まない方の引用符で本文を囲む。
        let quote = if pattern.contains('"') { '\'' } else { '"' };
        let command = format!("python3 -c {quote}open(file, {pattern}){quote}");
        assert_eq!(
            check(&command),
            write_one_liner("python3"),
            "pattern {pattern} should be detected",
        );
    }
}

#[test]
fn detects_sed_read_only() {
    // 読み取り専用の用途でもコマンドごと拒否する。
    // 案内するツールが変わるので、ファイルへ書き込まないことを完全比較で固定する。
    assert_eq!(check("sed -n '1,10p' src/main.rs"), sed_or_awk(false));
}

#[test]
fn detects_sed_pipe_filter() {
    assert_eq!(check("cat log.txt | sed 's/foo/bar/'"), sed_or_awk(false));
}

#[test]
fn detects_sed_script_file_redirect_and_copy_back() {
    let command = concat!(
        "sed -f fix.sed src/Main.hs > /tmp/tmp.hs ",
        "&& cp /tmp/tmp.hs src/Main.hs",
    );
    assert_eq!(check(command), sed_or_awk(true));
}

#[test]
fn detects_sed_piped_into_tee() {
    assert_eq!(
        check("sed 's/foo/bar/' a.txt | tee b.txt"),
        sed_or_awk(true)
    );
}

#[test]
fn detects_sed_read_only_before_redirect_of_other_command() {
    // sedのコマンドの終わり以降のリダイレクトは別コマンドのもの。
    assert_eq!(
        check("sed -n 1p a.txt && echo done > log.txt"),
        sed_or_awk(false)
    );
}

#[test]
fn detects_sed_read_only_before_flag_of_command_on_next_line() {
    // 改行より後ろは別のコマンドなので、その`-i`はsedのフラグではない。
    assert_eq!(check("sed -n 1p a.txt\ngrep -i x b.txt"), sed_or_awk(false));
}

#[test]
fn detects_awk_read_only_before_flag_of_command_on_next_line() {
    assert_eq!(
        check("awk 'NR == 1' a.txt\ngrep -i foo b.txt"),
        sed_or_awk(false)
    );
}

#[test]
fn detects_sed_read_only_with_flag_text_inside_script() {
    // 引用符の中の`-i`はスクリプトの一部でフラグではない。
    assert_eq!(check("sed -n 's/a -i b/p' a.txt"), sed_or_awk(false));
}

#[test]
fn detects_awk_read_only() {
    assert_eq!(check("awk '{print $1}' a.txt"), sed_or_awk(false));
}

#[test]
fn detects_awk_redirect_and_copy_back() {
    // in-place編集のフラグを封じた後に実際に使われた、
    // 一時ファイルへ出力してから書き戻す手口。
    let command = concat!(
        "awk '/^test-suite/ { t = 1 } t && /^    text >=2.1 && <2.2,$/ { next } { print }' ",
        "foo.cabal > /tmp/tmp.cabal && cp /tmp/tmp.cabal foo.cabal",
    );
    assert_eq!(check(command), sed_or_awk(true));
}

#[test]
fn detects_every_rejected_command_variant() {
    for name in ["sed", "gsed", "awk", "gawk", "mawk", "nawk"] {
        let command = format!("{name} 'x' a.txt");
        assert_eq!(
            check(&command),
            sed_or_awk(false),
            "command {name} should be detected",
        );
    }
}

#[test]
fn detects_rejected_command_with_path_prefix() {
    assert_eq!(check("/usr/bin/awk '{print}' a.txt"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_with_alias_escape() {
    assert_eq!(check("\\sed -n 1p a.txt"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_with_quoted_name() {
    // コマンド名を引用符で囲んでも実行されるコマンドは同じ。
    for command in [
        "'sed' -n 1p a.txt",
        "\"awk\" 1 a.txt",
        "s\"e\"d -n 1p a.txt",
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(false),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_rejected_command_after_assignment() {
    assert_eq!(check("LC_ALL=C sed -n 1p a.txt"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_after_prefix_command() {
    for command in [
        "env LC_ALL=C awk '{print}' a.txt",
        "sudo sed -n 1p a.txt",
        "time awk '{print}' a.txt",
        "find . -name '*.hs' | xargs -0 sed -n 1p",
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(false),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_rejected_command_after_option_value_of_prefix_command() {
    // `sudo -u root`の`root`のようなオプションの値や、
    // `timeout 60`の`60`のようなコマンドより前の引数を、実行されるコマンドと取り違えない。
    for command in [
        "sudo -u root sed -n 1p a.txt",
        "timeout 60 awk '{print}' a.txt",
        "find . -name '*.hs' | xargs -n 1 sed -n 1p",
        "nice -n 5 awk '{print}' a.txt",
        "env -u LANG sed -n 1p a.txt",
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(false),
            "{command} should be detected"
        );
    }
    // ファイルへ書き込むフィルタも同じ。
    assert_eq!(
        check("sudo -u root grep -v x a.txt > b.txt"),
        filter_output_to_file("grep"),
    );
    assert_eq!(
        check("grep -v x a.txt | sudo -u root tee b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn skips_rejected_command_name_as_argument_behind_prefix_command() {
    // ラッパーが実行するコマンドへの引数は、実行されるコマンドではない。
    assert_eq!(check("sudo grep -rn sed src/"), Outcome::Pass);
    assert_eq!(check("timeout 60 rg awk src/"), Outcome::Pass);
}

#[test]
fn detects_rejected_command_in_find_exec() {
    assert_eq!(
        check("find . -name '*.hs' -exec sed -n 1p {} \\;"),
        sed_or_awk(false)
    );
}

#[test]
fn detects_rejected_command_in_command_substitution() {
    assert_eq!(check("x=$(awk 'NR == 1' a.txt)"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_in_arithmetic() {
    assert_eq!(
        check("echo $(( $(sed -n 1p a.txt) + 1 ))"),
        sed_or_awk(false)
    );
    assert_eq!(check("(( x = $(awk 'NR == 1' a.txt) ))"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_in_subshell() {
    assert_eq!(check("(cd src && sed -n 1p a.txt)"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_in_command_string() {
    // シェルへ渡すコマンド文字列は、引用符の中でも実行されるコマンドとして検査する。
    assert_eq!(
        check("bash -c 'cd src && sed -i s/a/b/ main.rs'"),
        sed_or_awk(true),
    );
    assert_eq!(
        check("nix-shell -p gawk --run \"awk '{print \\$1}' a.txt\""),
        sed_or_awk(false),
    );
}

#[test]
fn skips_command_run_in_other_environment() {
    // リモートやコンテナの中のファイルは組み込みのツールで扱えないので、検査しない。
    for command in [
        "ssh host 'sed -n 1p /etc/hosts'",
        "ssh host sed -i s/a/b/ /etc/hosts",
        "ssh host \"grep -v x a.txt > b.txt\"",
        "ssh host bash -c 'sed -i s/a/b/ /etc/hosts'",
        "timeout 60 ssh host awk 1 /etc/hosts",
        "docker exec app sh -c 'sed -i s/a/b/ /etc/hosts'",
        "docker compose exec web perl -pi -e s/a/b/ f",
        "podman exec app node -e 'fs.writeFileSync(\"a\", \"x\")'",
        "kubectl exec pod -- awk '{print $1}' f",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_command_run_in_other_environment_behind_watch() {
    // `watch`が実行する`ssh`も別の環境への入り口。
    // 後ろの引数を`watch`のコマンド文字列として解析しない。
    for command in [
        "watch -n1 ssh host 'sed -n 1p a'",
        "watch -n 1 ssh host 'sed -n 1p a'",
        "watch ssh host sed -i s/a/b/ f",
        "watch 'ssh host \"sed -n 1p a\"'",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn detects_rejected_command_behind_watch() {
    // 引用符で囲まずに`watch`へ渡したコマンドも、引用符で囲んだコマンド文字列も検査する。
    for command in [
        "watch sed -n 1p a.txt",
        "watch -n 1 awk '{print}' a.txt",
        "watch 'sed -n 1p a.txt'",
        "watch -n 1 'sed -n 1p a.txt | head'",
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(false),
            "{command} should be detected"
        );
    }
}

#[test]
fn detects_local_part_of_command_run_in_other_environment() {
    // 二重引用符の中のコマンド置換は、手元のシェルが展開する。
    assert_eq!(
        check("ssh host \"echo $(sed -n 1p a.txt)\""),
        sed_or_awk(false)
    );
    // 手元側のパイプとリダイレクトは、手元のファイルへ書き込む。
    assert_eq!(
        check("ssh host cat a.txt | grep -v x > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_command_after_argument_named_like_other_environment() {
    // パスやオプションの値として書かれた`ssh`や`exec`は、別の環境への入り口ではない。
    for (command, writes_file) in [
        (
            "find /etc/ssh -name '*.conf' -exec sed -i s/a/b/ {} +",
            true,
        ),
        ("find . -name ssh -exec sed -n 1p {} +", false),
        ("sudo -u ssh sed -i s/a/b/ f", true),
        ("ls ssh | xargs sed -n 1p", false),
        ("cp a.txt ssh && sed -n 1p ssh", false),
        (
            "find /var/lib/docker -name exec -exec sed -n 1p {} +",
            false,
        ),
    ] {
        assert_eq!(
            check(command),
            sed_or_awk(writes_file),
            "{command} should be detected",
        );
    }
    // 引数の`ssh`より後ろに書かれたin-place編集のフラグも見る。
    assert_eq!(check("perl -e 1 ssh -pi a.txt"), in_place_edit("perl"));
}

#[test]
fn detects_rejected_command_on_new_line() {
    assert_eq!(check("ls\nsed -n 1p a.txt"), sed_or_awk(false));
}

#[test]
fn detects_rejected_command_after_keyword() {
    assert_eq!(
        check("for f in *.hs; do awk 'NR == 1' \"$f\"; done"),
        sed_or_awk(false),
    );
    assert_eq!(
        check("if true; then sed -n 1p a.txt; fi"),
        sed_or_awk(false)
    );
}

#[test]
fn detects_rejected_command_after_stderr_merge() {
    // `2>&1`の`&`はリダイレクト演算子の一部で、
    // その後ろのパイプの先がコマンド名の位置になる。
    assert_eq!(check("nix fmt 2>&1 | sed 's/x//'"), sed_or_awk(false));
}

#[test]
fn skips_rejected_command_name_as_argument() {
    // コマンド名の位置に無い単語は検索語などの引数。
    assert_eq!(check("grep -rn sed src/"), Outcome::Pass);
}

#[test]
fn skips_rejected_command_name_in_message() {
    assert_eq!(
        check("git commit -m \"replace sed and awk\""),
        Outcome::Pass
    );
    assert_eq!(check("git commit -m \"sed -i is rejected\""), Outcome::Pass);
}

#[test]
fn skips_rejected_command_name_in_grep_alternation() {
    // 引用符の中の`|`はパイプではなく検索パターンの一部。
    assert_eq!(check("grep -n 'foo\\|sed\\|awk' a.txt"), Outcome::Pass);
    assert_eq!(check("grep -n 'sed\\|awk' a.txt"), Outcome::Pass);
}

#[test]
fn skips_rejected_command_name_in_jq_string() {
    assert_eq!(check("jq 'select(test(\"awk\"))' a.json"), Outcome::Pass);
}

#[test]
fn skips_rejected_command_name_as_redirect_target() {
    assert_eq!(check("echo x > awk"), Outcome::Pass);
}

#[test]
fn detects_grep_redirect_and_copy_back() {
    // 理由文に検出したコマンド名が載ることを完全比較で固定する。
    let command = concat!(
        "grep -v '^import Himari$' src/Main.hs > /tmp/tmp.hs ",
        "&& cp /tmp/tmp.hs src/Main.hs",
    );
    assert_eq!(check(command), filter_output_to_file("grep"));
}

#[test]
fn detects_every_filter_command_variant() {
    for name in ["grep", "egrep", "fgrep"] {
        let command = format!("{name} -v x a.txt > b.txt");
        assert_eq!(check(&command), filter_output_to_file(name));
    }
}

#[test]
fn detects_grep_with_path_prefix() {
    // パス付きでも理由文にはコマンド名本体だけが載る。
    assert_eq!(
        check("/usr/bin/grep -v x a.txt > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_grep_redirect_forms() {
    // 標準出力をファイルへ向けるリダイレクトは、書き方を問わずファイルへの書き込み。
    for command in [
        "grep -v x a.txt > b.txt",
        "grep -v x a.txt >> b.txt",
        "grep -v x a.txt >b.txt",
        "grep -v x a.txt 1> b.txt",
        "grep -v x a.txt >| b.txt",
        "grep -v x a.txt &> b.txt",
        "grep -v x a.txt &>> b.txt",
        "grep -v x a.txt > \"my file.txt\"",
        "grep -v x a.txt > \"$tmp\"",
        "> b.txt grep -v x a.txt",
    ] {
        assert_eq!(
            check(command),
            filter_output_to_file("grep"),
            "{command} should be detected",
        );
    }
}

#[test]
fn detects_grep_redirect_at_end_of_pipeline() {
    assert_eq!(
        check("cat a.txt | grep -v x > b.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn detects_grep_piped_through_other_command_then_redirected() {
    // 別コマンドに通しても書き込まれる内容はgrepが作ったもの。
    assert_eq!(
        check("grep -v x a.txt | sort -u > b.txt"),
        filter_output_to_file("grep"),
    );
    assert_eq!(
        check("grep -v x a.txt |& sort -u > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_grep_piped_into_tee() {
    assert_eq!(
        check("grep -v x a.txt | tee b.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn detects_grep_piped_into_tee_with_flag() {
    assert_eq!(
        check("grep -v x a.txt | tee -a b.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn detects_grep_piped_into_sponge() {
    assert_eq!(
        check("grep -v x a.txt | sponge a.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn detects_grep_piped_into_tee_behind_prefix_command() {
    assert_eq!(
        check("grep -v x a.txt | sudo tee b.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn detects_grep_piped_into_redirected_compound_command() {
    // 複合コマンドに付いたリダイレクトも、パイプラインの後ろのコマンドのリダイレクト。
    let command = "grep -v x a.txt | while read -r line; do echo \"$line\"; done > b.txt";
    assert_eq!(check(command), filter_output_to_file("grep"));
}

#[test]
fn detects_grep_redirect_after_process_substitution() {
    // プロセス置換の中の`|`や`)`ではgrepのコマンドの終わりとみなさない。
    assert_eq!(
        check("grep -v x <(sort a.txt | uniq) > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_grep_redirect_after_stderr_redirect() {
    assert_eq!(
        check("grep -v x a.txt 2>/dev/null > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_grep_redirect_in_compound_command() {
    assert_eq!(
        check("cd src && grep -v x a.txt > b.txt"),
        filter_output_to_file("grep"),
    );
}

#[test]
fn detects_grep_redirect_after_file_name_ending_in_digit() {
    // `file2`の`2`はファイル記述子番号ではなく引数の一部なので、
    // 直後の`>`は標準出力のリダイレクトになる。
    assert_eq!(
        check("grep -v x file2>b.txt"),
        filter_output_to_file("grep")
    );
}

#[test]
fn skips_grep_read_only() {
    assert_eq!(check("grep -rn foo src/"), Outcome::Pass);
}

#[test]
fn skips_greater_than_in_grep_pattern() {
    // 引用符の中の`>`はリダイレクトではなく検索パターン。
    assert_eq!(check("grep -n 'a > b' a.txt"), Outcome::Pass);
    assert_eq!(check("grep -n \"a > b\" a.txt"), Outcome::Pass);
    // 引用符の中のシェルのメタ文字は、どれも検索パターンの一部。
    assert_eq!(check("grep 'a > b | sed; d' a.txt"), Outcome::Pass);
}

#[test]
fn skips_grep_redirect_to_special_file() {
    for target in ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"] {
        let command = format!("grep -q x a.txt > {target}");
        assert_eq!(
            check(&command),
            Outcome::Pass,
            "{command} should be skipped"
        );
    }
}

#[test]
fn skips_grep_redirect_not_writing_stdout_to_file() {
    for command in [
        "grep -rn x src/ 2> err.log",
        "grep -rn x src/ >&2",
        "grep -rn x src/ 2>&1",
        "grep -rn x src/ 2>&1 | head",
        "grep -v x < a.txt",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command} should be skipped");
    }
}

#[test]
fn skips_redirect_of_other_command_after_grep() {
    // grepのコマンドの終わり以降のリダイレクトは別コマンドのもの。
    assert_eq!(
        check("grep -q x a.txt && echo done > log.txt"),
        Outcome::Pass
    );
}

#[test]
fn skips_grep_piped_to_other_command() {
    assert_eq!(check("grep -rn x src/ | sort -u"), Outcome::Pass);
}

#[test]
fn skips_grep_piped_into_tee_to_special_file() {
    assert_eq!(
        check("grep -rn x src/ | tee /dev/stderr | wc -l"),
        Outcome::Pass
    );
}

#[test]
fn skips_redirect_after_or_operator() {
    assert_eq!(
        check("grep -q x a.txt || echo failed > log.txt"),
        Outcome::Pass
    );
}

#[test]
fn skips_grep_inside_command_substitution() {
    // `$(...)`の外のリダイレクトはgrepではなく`echo`のもの。
    assert_eq!(check("echo \"$(grep x a.txt)\" > b.txt"), Outcome::Pass);
}

#[test]
fn skips_redirect_of_grep_used_as_argument() {
    // コマンド名の位置に無いgrepは対象外。
    assert_eq!(check("echo grep > b.txt"), Outcome::Pass);
}

#[test]
fn detects_cat_heredoc_file_creation() {
    assert_eq!(check("cat > a.txt <<'EOF'\nhello\nEOF"), heredoc_file());
}

#[test]
fn detects_cat_heredoc_with_redirect_after_marker() {
    assert_eq!(check("cat <<'EOF' > a.txt\nhello\nEOF"), heredoc_file());
}

#[test]
fn detects_cat_heredoc_append() {
    assert_eq!(check("cat >> a.txt <<EOF\nhello\nEOF"), heredoc_file());
}

#[test]
fn detects_cat_heredoc_with_tab_stripping() {
    assert_eq!(check("cat <<-EOF > a.txt\n\thello\nEOF"), heredoc_file());
}

#[test]
fn detects_cat_herestring() {
    assert_eq!(check("cat <<< 'hello' > a.txt"), heredoc_file());
}

#[test]
fn detects_cat_heredoc_piped_into_tee() {
    assert_eq!(check("cat <<'EOF' | tee a.txt\nhello\nEOF"), heredoc_file());
}

#[test]
fn detects_cat_heredoc_in_compound_command() {
    assert_eq!(
        check("mkdir -p d && cat > d/a.txt <<'EOF'\nhello\nEOF"),
        heredoc_file()
    );
}

#[test]
fn detects_cat_heredoc_with_path_prefix() {
    assert_eq!(
        check("/bin/cat > a.txt <<'EOF'\nhello\nEOF"),
        heredoc_file()
    );
}

#[test]
fn skips_cat_heredoc_without_file_output() {
    assert_eq!(check("cat <<'EOF'\nhello\nEOF"), Outcome::Pass);
}

#[test]
fn skips_cat_heredoc_in_command_substitution() {
    // コミットメッセージを渡すためのよくある書き方はファイルを作らない。
    assert_eq!(
        check("git commit -m \"$(cat <<'EOF'\nfeat: x\nEOF\n)\""),
        Outcome::Pass
    );
}

#[test]
fn skips_cat_heredoc_piped_to_other_command() {
    assert_eq!(
        check("cat <<'EOF' | gh pr comment 1 --body-file -\nhello\nEOF"),
        Outcome::Pass,
    );
}

#[test]
fn skips_cat_heredoc_to_dev_null() {
    assert_eq!(check("cat > /dev/null <<'EOF'\nhello\nEOF"), Outcome::Pass);
}

#[test]
fn skips_cat_file_redirect_without_heredoc() {
    // ヒアドキュメントを使わないファイルの連結は対象外。
    assert_eq!(check("cat a.txt b.txt > c.txt"), Outcome::Pass);
}

#[test]
fn skips_heredoc_of_piped_command_after_cat() {
    // パイプの後ろのコマンドのヒアドキュメントはcat自身の入力ではない。
    assert_eq!(
        check("cat a.txt | diff - <(cat <<'EOF'\nx\nEOF\n) > d.txt"),
        Outcome::Pass,
    );
}

#[test]
fn skips_heredoc_marker_inside_quotes() {
    assert_eq!(check("cat a.txt \"<<EOF\" > b.txt"), Outcome::Pass);
}

#[test]
fn skips_flag_of_other_command() {
    // grepの`-i`はperlのin-place編集のフラグではない。
    // perlの`-ne`はインラインスクリプトとして拒否する。
    assert_eq!(
        check("perl -ne 'print' a.txt && grep -i foo b.txt"),
        inline_script("perl", "-e"),
    );
}

#[test]
fn skips_flag_of_command_on_next_line() {
    assert_eq!(
        check("perl -ne 'print' a.txt\ngrep -i foo b.txt"),
        inline_script("perl", "-e"),
    );
}

#[test]
fn skips_python_script_execution() {
    assert_eq!(check("python3 script.py"), Outcome::Pass);
}

#[test]
fn skips_python_read_only_oneliner() {
    // ファイルへ書き込まないワンライナーは、インラインスクリプトとして拒否する。
    assert_eq!(
        check("python3 -c \"print(open('config.json').read())\""),
        inline_script("python3", "-c"),
    );
}

#[test]
fn skips_python_open_with_filename_starting_with_mode_letter() {
    assert_eq!(
        check("python3 -c \"print(open('albums.json').read())\""),
        inline_script("python3", "-c"),
    );
}

#[test]
fn skips_node_script_execution() {
    assert_eq!(check("node build.js"), Outcome::Pass);
}

#[test]
fn skips_write_pattern_without_interpreter() {
    assert_eq!(check("grep -r 'writeFileSync' src/"), Outcome::Pass);
}

#[test]
fn skips_word_containing_command_name() {
    assert_eq!(check("parsedump -i input.bin"), Outcome::Pass);
}

#[test]
fn skips_command_inside_quotes() {
    // 引用符の中は1つの引数で、`;`の後ろに書かれていてもコマンドではない。
    assert_eq!(check("echo \"sed -i\""), Outcome::Pass);
    assert_eq!(check("echo \"a; sed -i x\""), Outcome::Pass);
    assert_eq!(check("echo 'a && grep -v x a.txt > b.txt'"), Outcome::Pass);
}

#[test]
fn skips_interpreter_name_inside_quotes() {
    // 引用符の中の処理系の名前は引数の一部なので、ワンライナーとはみなさない。
    assert_eq!(
        check("git commit -m \"reject node writeFileSync one-liners\""),
        Outcome::Pass,
    );
}

#[test]
fn detects_combined_flag_containing_i_as_false_positive() {
    // `i`を含む結合フラグは読み取り専用でも誤検知として検出される。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(check("perl -Mstrict -e 'print 1'"), in_place_edit("perl"));
}

#[test]
fn detects_filename_matching_mode_letter_as_false_positive() {
    // ファイル名がモード文字そのものの場合は読み取りでも誤検知として検出される。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(
        check("python3 -c \"print(open('a').read())\""),
        write_one_liner("python3"),
    );
}

#[test]
fn detects_write_pattern_in_other_command_as_false_positive() {
    // 書き込みパターンの探索はコマンド文字列全体に対して行うため、
    // 別コマンド側の文字列でも誤検知として検出される。
    // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
    assert_eq!(
        check("rg 'File.write' src/ && ruby -e 'puts 1'"),
        write_one_liner("ruby"),
    );
}

#[test]
fn skips_unrelated_command() {
    assert_eq!(check("ls -la"), Outcome::Pass);
}

#[test]
fn skips_empty() {
    assert_eq!(check(""), Outcome::Pass);
}
