//! ファイル書き換えコマンドの検出ロジック。

use crate::command::{basename, command_positions};
use crate::denial::Denial;
use crate::interpreter::interpreter_of;
use crate::shell::{Pipeline, Script, Stage};

/// in-place編集フラグ(`-i`)を持ちうるコマンドか。
///
/// sedはコマンドごと拒否するが、
/// `ionice sed -i`のように知らないコマンド越しでコマンド名の位置と判定できない場合に備えて残す。
fn is_inplace_capable(word: &str) -> bool {
    matches!(basename(word), "sed" | "perl" | "ruby")
}

/// ワンライナーでファイルを書き換えうるスクリプト処理系の名前か。
fn is_interpreter(word: &str) -> bool {
    interpreter_of(basename(word)).is_some()
}

/// 引数がin-place編集フラグか。
///
/// `-i`は`-pi`や`-i.bak`のような結合形でも書かれるため、
/// `--`で始まらないフラグは`i`を含むかどうかで判定する。
fn is_inplace_flag(arg: &str) -> bool {
    arg.starts_with("--in-place")
        || (!arg.starts_with("--") && arg.starts_with('-') && arg.contains('i'))
}

/// コマンドの引数にin-place編集フラグが含まれるか。
///
/// 引数は引用符を外した単語なので、
/// `sed 's/a -i b/'`のようなスクリプトの中の`-i`は1つの引数の一部でフラグにはならない。
fn has_inplace_flag(args: &[String]) -> bool {
    args.iter().any(|arg| is_inplace_flag(arg))
}

/// `open(`の引数の中に現れたら書き込みとみなす文字列。
///
/// PythonやRubyの`open("file", "w")`形式の書き込みモードと、
/// Perlの`open($fh, '>', "file")`形式の書き込みリダイレクトに対応する。
///
/// `open('albums.json')`のようなファイル名を誤検出しないように、
/// モードは引用符で閉じた完全な文字列のみを対象にする。
/// ただし`open('a')`のようにファイル名がモード文字そのものの場合は誤検出する。
/// 誤検知を厳密に潰すよりワンライナー抑止側へ倒す方針なので許容している。
///
/// Perl形式の`'>`と`">`は閉じ引用符を要求しないため、
/// `">"`との比較式のような無関係な並びにも一致する限界がある。
///
/// 検索対象はコンパイル時に確定するため、
/// 実行時に引用符とモードを組み立てずに静的な配列として持つ。
#[rustfmt::skip]
const WRITE_OPEN_PATTERNS: [&str; 44] = [
    "'w'", "'a'", "'x'", "'wb'", "'ab'", "'xb'", "'wt'", "'at'", "'xt'",
    "'w+'", "'a+'", "'x+'", "'r+'", "'w+b'", "'a+b'", "'x+b'", "'r+b'",
    "'rb+'", "'wb+'", "'ab+'", "'xb+'",
    "\"w\"", "\"a\"", "\"x\"", "\"wb\"", "\"ab\"", "\"xb\"", "\"wt\"", "\"at\"", "\"xt\"",
    "\"w+\"", "\"a+\"", "\"x+\"", "\"r+\"", "\"w+b\"", "\"a+b\"", "\"x+b\"", "\"r+b\"",
    "\"rb+\"", "\"wb+\"", "\"ab+\"", "\"xb+\"",
    "'>", "\">",
];

/// `open(`の引数部分に書き込みモードの指定があるか。
fn open_args_have_write_mode(args: &str) -> bool {
    WRITE_OPEN_PATTERNS.iter().any(|p| args.contains(p))
}

/// `open(`の後ろから対応する閉じ括弧までの引数部分を取り出す。
///
/// 引数に`os.path.expanduser('~/a')`のような関数呼び出しが入れ子になっていても、
/// 括弧の深さを数えて対応する`)`までを引数として扱う。
/// 対応する`)`が無い場合は末尾までを引数とみなす。
fn open_call_args(rest: &str) -> &str {
    let mut depth: usize = 0;
    for (i, c) in rest.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => {
                if depth == 0 {
                    return &rest[..i];
                }
                depth -= 1;
            }
            _ => {}
        }
    }
    rest
}

/// コマンド文字列のどこかに現れたら書き込みとみなすメソッド名や関数名。
///
/// `(`を付けていないパターンは、
/// `writeFileSync`や`File.binwrite`のような同期版・非同期版などの派生形を、
/// 前方一致で拾うための意図的な形。
#[rustfmt::skip]
const WRITE_CALL_PATTERNS: [&str; 9] = [
    // pathlibなどの書き込みメソッド。
    "write_text(", "write_bytes(",
    // Node.jsのfsモジュールの書き込み関数。
    "writeFile", "appendFile", "createWriteStream",
    // Rubyの書き込みメソッド。
    "File.write", "File.binwrite", "IO.write", "IO.binwrite",
];

/// コマンド文字列全体にファイル書き込みを示すパターンがあるか。
///
/// `-c`や`-e`のワンライナーに限らずヒアドキュメントで渡されたコードも、
/// コマンド文字列全体を見ることで同時にカバーする。
///
/// パターンごとの`contains`による素朴な線形走査を繰り返す。
/// 入力は1回のBashツール呼び出しのコマンド文字列で高々数KB程度という前提で、
/// この規模なら走査回数を最適化しても差は観測できない。
fn has_write_pattern(command: &str) -> bool {
    WRITE_CALL_PATTERNS.iter().any(|p| command.contains(p))
        // `open(`の引数に書き込みモードがあるか。
        || command.match_indices("open(").any(|(i, matched)| {
            open_args_have_write_mode(open_call_args(&command[i + matched.len()..]))
        })
}

/// 用途を問わずコマンドごと拒否するコマンドの名前か。
///
/// sedとawkはファイルの書き換えに使われることがほとんどで、
/// in-place編集のフラグを封じても、
/// 一時ファイルへ出力してから`cp`で書き戻すような方法で同じことができてしまう。
/// 書き換えの方法を個別に追いかけずに、
/// コマンドそのものを拒否する。
fn is_rejected_command(name: &str) -> bool {
    matches!(name, "sed" | "gsed" | "awk" | "gawk" | "mawk" | "nawk")
}

/// 出力をファイルへ書き込むと書き換えとみなすコマンドの名前か。
///
/// 検索や読み取りにも日常的に使うためコマンドごとは拒否しないが、
/// `grep -v`で行を消した結果を一時ファイルへ出力して書き戻すような使い方を止める。
fn is_filter_command(name: &str) -> bool {
    matches!(name, "grep" | "egrep" | "fgrep")
}

/// 出力先にしてもファイルの書き換えにならない特殊ファイル。
const HARMLESS_OUTPUT_TARGETS: [&str; 4] = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"];

/// 出力先の名前が通常のファイルを指すか。
fn is_file_target(target: &str) -> bool {
    !target.is_empty() && !HARMLESS_OUTPUT_TARGETS.contains(&target)
}

/// `tee`や`sponge`のように、標準入力をファイルへ書き込むコマンドか。
fn writes_stdin_to_file(stage: &Stage) -> bool {
    command_positions(&stage.words).into_iter().any(|position| {
        matches!(basename(&stage.words[position]), "tee" | "sponge")
            && stage.words[position + 1..]
                .iter()
                .any(|arg| !arg.starts_with('-') && is_file_target(arg))
    })
}

/// `pipeline`の`index`番目のコマンドの出力がファイルへ書き込まれるか。
///
/// 以下のいずれかをファイルへの書き込みとみなす。
///
/// - リダイレクト(`>`や`>>`や`>|`や`&>`)で標準出力をファイルへ向けている
/// - パイプで繋いだ`tee`や`sponge`でファイルへ書き込んでいる
///
/// 出力を`sort`などの別コマンドに通してからリダイレクトする場合も、
/// 書き込まれる内容は元のコマンドが作ったものなので、
/// パイプラインの最後のコマンドまでのリダイレクトを見る。
///
/// 書き換えの結果を一時ファイルへ出力してから`cp`や`mv`で書き戻す手口を、
/// 書き戻し側の書き方に依らず止めるため、
/// 書き戻しの有無は見ずにファイルへの出力そのものを検出する。
/// `2>`のような標準出力以外のリダイレクトと、
/// `>&2`のようなファイル記述子の複製と、
/// `/dev/null`のような特殊ファイルへの出力は対象外。
fn writes_file(pipeline: &Pipeline, index: usize) -> bool {
    let redirected = pipeline.stages[index..]
        .iter()
        .flat_map(|stage| &stage.output_files)
        .any(|target| is_file_target(target));
    redirected
        || pipeline.stages[index + 1..]
            .iter()
            .any(writes_stdin_to_file)
}

/// コマンド名の位置にある単語から、
/// コマンドごと拒否するコマンドと、
/// 出力をファイルへ書き込む書き換え用途のコマンドと、
/// catとヒアドキュメントによるファイルの作成を検出する。
///
/// sedとawkは、in-place編集のフラグか出力のファイルへの書き込みがあれば、
/// ファイルへ書き込むものとして区別する。
/// 代わりに案内するツールが変わるため。
///
/// ヒアドキュメント(`<<`)とヒアストリング(`<<<`)は、
/// cat自身の標準入力に繋がっているものだけを対象にする。
fn detect_command(script: &Script) -> Option<Denial> {
    for (pipeline, index, stage) in script.stages() {
        for position in command_positions(&stage.words) {
            let name = basename(&stage.words[position]);
            if is_rejected_command(name) {
                let writes_file =
                    has_inplace_flag(&stage.words[position + 1..]) || writes_file(pipeline, index);
                return Some(Denial::SedOrAwk { writes_file });
            }
            if is_filter_command(name) && writes_file(pipeline, index) {
                return Some(Denial::FilterOutputToFile {
                    command: name.to_owned(),
                });
            }
            if name == "cat" && stage.reads_heredoc && writes_file(pipeline, index) {
                return Some(Denial::HeredocFile);
            }
        }
    }
    None
}

/// 解析したコマンド文字列からファイル書き換えを検出する。
///
/// `command`は解析する前のコマンド文字列で、
/// ヒアドキュメントの本文も含めて書き込みパターンを探すために使う。
///
/// 検出した場合は拒否する操作の種類を返し、
/// 検出しなければ`None`を返す。
pub fn detect(command: &str, script: &Script) -> Option<Denial> {
    // sed/perl/rubyのin-place編集フラグ。
    // コマンド名の位置にあるかは問わず、同じ単純コマンドの後ろの引数を見る。
    let inplace = script.stages().find_map(|(_, _, stage)| {
        stage.words.iter().enumerate().find_map(|(i, word)| {
            (is_inplace_capable(word) && has_inplace_flag(&stage.words[i + 1..]))
                .then(|| basename(word))
        })
    });
    match inplace {
        // sedはコマンドごと拒否するので、
        // in-place編集を止めても別の書き方で再試行させないように同じ禁止文にまとめる。
        Some("sed") => return Some(Denial::SedOrAwk { writes_file: true }),
        Some(command) => {
            return Some(Denial::InPlaceEdit {
                command: command.to_owned(),
            });
        }
        None => {}
    }

    // sedとawkの使用と、grepなどの出力のファイルへの書き込みと、
    // catとヒアドキュメントによるファイルの作成。
    if let Some(detected) = detect_command(script) {
        return Some(detected);
    }

    // スクリプト処理系のワンライナーによる書き込み推定。
    let interpreter = script
        .stages()
        .flat_map(|(_, _, stage)| &stage.words)
        .find(|word| is_interpreter(word));
    if let Some(interpreter) = interpreter
        && has_write_pattern(command)
    {
        return Some(Denial::WriteOneLiner {
            command: basename(interpreter).to_owned(),
        });
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// コマンド文字列を解析してから検出する。
    fn detect(command: &str) -> Option<Denial> {
        let script = Script::parse(command);
        assert_eq!(script.parse_error, None, "{command} should be parsed");
        super::detect(command, &script)
    }

    #[test]
    fn detects_sed_inplace() {
        // sedはコマンドごと拒否するので、
        // in-place編集はsedによるファイルへの書き込みとして検出する。
        assert_eq!(
            detect("sed -i 's/foo/bar/' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_with_backup_suffix() {
        assert_eq!(
            detect("sed -i.bak 's/foo/bar/' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_combined_flags() {
        assert_eq!(
            detect("sed -ri 's/foo(x)/bar\\1/' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_long_flag() {
        assert_eq!(
            detect("sed --in-place 's/foo/bar/' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_long_flag_with_suffix() {
        assert_eq!(
            detect("sed --in-place=.bak 's/foo/bar/' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_in_compound_command() {
        assert_eq!(
            detect("cd src && sed -i 's/foo/bar/' main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_with_path_prefix() {
        assert_eq!(
            detect("/usr/bin/sed -i 's/foo/bar/' main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_inplace_after_option_value() {
        assert_eq!(
            detect("sudo -u root sed -i 's/foo/bar/' main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_inplace_behind_unknown_wrapper() {
        // 知らないコマンド越しではコマンド名の位置と判定できないが、
        // in-place編集のフラグがあれば検出する。
        assert_eq!(
            detect("ionice -c 3 sed -i 's/foo/bar/' main.rs"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
        assert_eq!(
            detect("ionice -c 3 perl -pi -e 's/foo/bar/' main.rs"),
            Some(Denial::InPlaceEdit {
                command: "perl".to_owned()
            }),
        );
    }

    #[test]
    fn skips_read_only_rejected_command_behind_unknown_wrapper_as_false_negative() {
        // 知らないコマンド越しの読み取り専用のsedは、コマンド名の位置と判定できないので見逃す。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert!(detect("ionice -c 3 sed -n 1p main.rs").is_none());
    }

    #[test]
    fn detects_inplace_of_rejected_command_variant() {
        // sedとawkの別名のin-place編集もファイルへの書き込みとして検出する。
        for command in [
            "gsed -i 's/foo/bar/' main.rs",
            "gawk -i inplace '{ print }' main.rs",
        ] {
            assert_eq!(
                detect(command),
                Some(Denial::SedOrAwk { writes_file: true }),
                "{command} should be detected as writing files",
            );
        }
    }

    #[test]
    fn detects_sed_inplace_flag_after_script_with_separator() {
        // 引用符の中の`;`ではコマンドの終わりとみなさず、後ろのフラグまで見る。
        assert_eq!(
            detect("sed -e 's/a/b/;s/c/d/' -i a.txt"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_awk_inplace_flag_after_script_with_braces() {
        assert_eq!(
            detect("gawk '{ print }' -i inplace a.txt"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_perl_inplace_flag_after_script_with_separator() {
        assert_eq!(
            detect("perl -pe 's/a/b/; s/c/d/' -i a.txt"),
            Some(Denial::InPlaceEdit {
                command: "perl".to_owned()
            }),
        );
    }

    #[test]
    fn detects_sed_inplace_after_line_continuation() {
        // 行末の`\`による行の継続は跨いでフラグを探す。
        assert_eq!(
            detect("sed \\\n  -i 's/a/b/' a.txt"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_perl_inplace() {
        // 理由文に載るコマンド名の取り違えが起きないことを完全比較で固定する。
        assert_eq!(
            detect("perl -i -pe 's/foo/bar/' README.md"),
            Some(Denial::InPlaceEdit {
                command: "perl".to_owned()
            }),
        );
    }

    #[test]
    fn detects_perl_inplace_combined_flags() {
        assert!(detect("perl -pi -e 's/foo/bar/' README.md").is_some());
    }

    #[test]
    fn detects_ruby_inplace() {
        assert_eq!(
            detect("ruby -i -pe 'gsub(/foo/, \"bar\")' README.md"),
            Some(Denial::InPlaceEdit {
                command: "ruby".to_owned()
            }),
        );
    }

    #[test]
    fn detects_inplace_with_path_prefix() {
        // パス付きでも理由文にはコマンド名本体だけが載る。
        assert_eq!(
            detect("/usr/bin/perl -i -pe 's/foo/bar/' README.md"),
            Some(Denial::InPlaceEdit {
                command: "perl".to_owned()
            }),
        );
    }

    #[test]
    fn detects_python_open_write() {
        let command = concat!(
            "python3 -c \"content = open('config.json').read().replace('a', 'b'); ",
            "open('config.json', 'w').write(content)\"",
        );
        assert!(detect(command).is_some());
    }

    #[test]
    fn detects_python_open_write_with_nested_call() {
        assert!(detect("python3 -c \"open(os.path.expanduser('~/a'), 'w').write(x)\"").is_some());
    }

    #[test]
    fn detects_python_open_write_without_closing_paren() {
        assert!(detect("python3 -c \"f = open('a.txt', 'w'\"").is_some());
    }

    #[test]
    fn detects_perl_open_append_mode() {
        assert!(detect("perl -e 'open($fh, \">>\", \"a.txt\"); print $fh \"x\"'").is_some());
    }

    #[test]
    fn detects_python_open_exclusive_create_mode() {
        assert!(detect("python3 -c \"open('out.txt', 'x').write('data')\"").is_some());
    }

    #[test]
    fn detects_python_open_reversed_binary_update_mode() {
        assert!(detect("python3 -c \"open('a.bin', 'rb+').write(b'x')\"").is_some());
    }

    #[test]
    fn detects_python_pathlib_write() {
        assert!(
            detect("python3 -c 'from pathlib import Path; Path(\"a.txt\").write_text(\"x\")'")
                .is_some()
        );
    }

    #[test]
    fn detects_python_heredoc_write() {
        assert!(
            detect("python3 <<EOF\nwith open('a.txt', 'w') as f:\n    f.write('x')\nEOF").is_some()
        );
    }

    #[test]
    fn detects_python_versioned_binary() {
        assert!(detect("python3.12 -c \"open('a.txt', 'w').write('x')\"").is_some());
    }

    #[test]
    fn detects_node_write_file() {
        assert_eq!(
            detect("node -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'"),
            Some(Denial::WriteOneLiner {
                command: "node".to_owned()
            }),
        );
    }

    #[test]
    fn detects_write_one_liner_of_every_interpreter() {
        // インラインスクリプトの検出対象の処理系は、
        // 書き込みを含むワンライナーでも同じように検出する。
        for command in [
            "pypy3 -c \"open('a.txt', 'w').write('x')\"",
            "ipython -c \"open('a.txt', 'w').write('x')\"",
            "nodejs -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
            "bun -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
            "tsx -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
            "ts-node -e 'require(\"fs\").writeFileSync(\"a.txt\", \"x\")'",
            "deno eval 'Deno.writeFileSync(\"a.txt\", new Uint8Array())'",
        ] {
            assert!(detect(command).is_some(), "{command} should be detected");
        }
    }

    #[test]
    fn detects_ruby_file_write() {
        assert!(detect("ruby -e 'File.write(\"a.txt\", \"x\")'").is_some());
    }

    #[test]
    fn detects_perl_open_write() {
        assert!(detect("perl -e 'open(my $fh, \">\", \"a.txt\"); print $fh \"x\"'").is_some());
    }

    #[test]
    fn detects_every_write_call_pattern() {
        for pattern in WRITE_CALL_PATTERNS {
            let command = format!("python3 -c \"{pattern}\"");
            assert!(
                detect(&command).is_some(),
                "pattern {pattern} should be detected",
            );
        }
    }

    #[test]
    fn detects_every_write_open_pattern() {
        for pattern in WRITE_OPEN_PATTERNS {
            // シェルの文法として正しくなるように、パターンが含まない方の引用符で本文を囲む。
            let quote = if pattern.contains('"') { '\'' } else { '"' };
            let command = format!("python3 -c {quote}open(file, {pattern}){quote}");
            assert!(
                detect(&command).is_some(),
                "pattern {pattern} should be detected",
            );
        }
    }

    #[test]
    fn detects_sed_read_only() {
        // 読み取り専用の用途でもコマンドごと拒否する。
        // 案内するツールが変わるので、ファイルへ書き込まないことを完全比較で固定する。
        assert_eq!(
            detect("sed -n '1,10p' src/main.rs"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_sed_pipe_filter() {
        assert_eq!(
            detect("cat log.txt | sed 's/foo/bar/'"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_sed_script_file_redirect_and_copy_back() {
        let command = concat!(
            "sed -f fix.sed src/Main.hs > /tmp/tmp.hs ",
            "&& cp /tmp/tmp.hs src/Main.hs",
        );
        assert_eq!(
            detect(command),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_piped_into_tee() {
        assert_eq!(
            detect("sed 's/foo/bar/' a.txt | tee b.txt"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_sed_read_only_before_redirect_of_other_command() {
        // sedのコマンドの終わり以降のリダイレクトは別コマンドのもの。
        assert_eq!(
            detect("sed -n 1p a.txt && echo done > log.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_sed_read_only_before_flag_of_command_on_next_line() {
        // 改行より後ろは別のコマンドなので、その`-i`はsedのフラグではない。
        assert_eq!(
            detect("sed -n 1p a.txt\ngrep -i x b.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_awk_read_only_before_flag_of_command_on_next_line() {
        assert_eq!(
            detect("awk 'NR == 1' a.txt\ngrep -i foo b.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_sed_read_only_with_flag_text_inside_script() {
        // 引用符の中の`-i`はスクリプトの一部でフラグではない。
        assert_eq!(
            detect("sed -n 's/a -i b/p' a.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_awk_read_only() {
        assert_eq!(
            detect("awk '{print $1}' a.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_awk_redirect_and_copy_back() {
        // in-place編集のフラグを封じた後に実際に使われた、
        // 一時ファイルへ出力してから書き戻す手口。
        let command = concat!(
            "awk '/^test-suite/ { t = 1 } t && /^    text >=2.1 && <2.2,$/ { next } { print }' ",
            "foo.cabal > /tmp/tmp.cabal && cp /tmp/tmp.cabal foo.cabal",
        );
        assert_eq!(
            detect(command),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
    }

    #[test]
    fn detects_every_rejected_command_variant() {
        for name in ["sed", "gsed", "awk", "gawk", "mawk", "nawk"] {
            let command = format!("{name} 'x' a.txt");
            assert_eq!(
                detect(&command),
                Some(Denial::SedOrAwk { writes_file: false }),
                "command {name} should be detected",
            );
        }
    }

    #[test]
    fn detects_rejected_command_with_path_prefix() {
        assert_eq!(
            detect("/usr/bin/awk '{print}' a.txt"),
            Some(Denial::SedOrAwk { writes_file: false }),
        );
    }

    #[test]
    fn detects_rejected_command_with_alias_escape() {
        assert!(detect("\\sed -n 1p a.txt").is_some());
    }

    #[test]
    fn detects_rejected_command_with_quoted_name() {
        // コマンド名を引用符で囲んでも実行されるコマンドは同じ。
        for command in [
            "'sed' -n 1p a.txt",
            "\"awk\" 1 a.txt",
            "s\"e\"d -n 1p a.txt",
        ] {
            assert!(detect(command).is_some(), "{command} should be detected");
        }
    }

    #[test]
    fn detects_rejected_command_after_assignment() {
        assert!(detect("LC_ALL=C sed -n 1p a.txt").is_some());
    }

    #[test]
    fn detects_rejected_command_after_prefix_command() {
        for command in [
            "env LC_ALL=C awk '{print}' a.txt",
            "sudo sed -n 1p a.txt",
            "time awk '{print}' a.txt",
            "find . -name '*.hs' | xargs -0 sed -n 1p",
        ] {
            assert!(detect(command).is_some(), "{command} should be detected");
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
                detect(command),
                Some(Denial::SedOrAwk { writes_file: false }),
                "{command} should be detected",
            );
        }
        // ファイルへ書き込むフィルタも同じ。
        assert!(detect("sudo -u root grep -v x a.txt > b.txt").is_some());
        assert!(detect("grep -v x a.txt | sudo -u root tee b.txt").is_some());
    }

    #[test]
    fn skips_rejected_command_name_as_argument_behind_prefix_command() {
        // ラッパーが実行するコマンドへの引数は、実行されるコマンドではない。
        assert!(detect("sudo grep -rn sed src/").is_none());
        assert!(detect("timeout 60 rg awk src/").is_none());
    }

    #[test]
    fn detects_rejected_command_in_find_exec() {
        assert!(detect("find . -name '*.hs' -exec sed -n 1p {} \\;").is_some());
    }

    #[test]
    fn detects_rejected_command_in_command_substitution() {
        assert!(detect("x=$(awk 'NR == 1' a.txt)").is_some());
    }

    #[test]
    fn detects_rejected_command_in_arithmetic() {
        assert!(detect("echo $(( $(sed -n 1p a.txt) + 1 ))").is_some());
        assert!(detect("(( x = $(awk 'NR == 1' a.txt) ))").is_some());
    }

    #[test]
    fn detects_rejected_command_in_subshell() {
        assert!(detect("(cd src && sed -n 1p a.txt)").is_some());
    }

    #[test]
    fn detects_rejected_command_in_command_string() {
        // シェルへ渡すコマンド文字列は、引用符の中でも実行されるコマンドとして検査する。
        assert_eq!(
            detect("bash -c 'cd src && sed -i s/a/b/ main.rs'"),
            Some(Denial::SedOrAwk { writes_file: true }),
        );
        assert_eq!(
            detect("nix-shell -p gawk --run \"awk '{print \\$1}' a.txt\""),
            Some(Denial::SedOrAwk { writes_file: false }),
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
            assert!(detect(command).is_none(), "{command} should be skipped");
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
            assert!(detect(command).is_none(), "{command} should be skipped");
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
                detect(command),
                Some(Denial::SedOrAwk { writes_file: false }),
                "{command} should be detected",
            );
        }
    }

    #[test]
    fn detects_local_part_of_command_run_in_other_environment() {
        // 二重引用符の中のコマンド置換は、手元のシェルが展開する。
        assert!(detect("ssh host \"echo $(sed -n 1p a.txt)\"").is_some());
        // 手元側のパイプとリダイレクトは、手元のファイルへ書き込む。
        assert!(detect("ssh host cat a.txt | grep -v x > b.txt").is_some());
    }

    #[test]
    fn detects_command_after_argument_named_like_other_environment() {
        // パスやオプションの値として書かれた`ssh`や`exec`は、別の環境への入り口ではない。
        for command in [
            "find /etc/ssh -name '*.conf' -exec sed -i s/a/b/ {} +",
            "find . -name ssh -exec sed -n 1p {} +",
            "sudo -u ssh sed -i s/a/b/ f",
            "ls ssh | xargs sed -n 1p",
            "cp a.txt ssh && sed -n 1p ssh",
            "find /var/lib/docker -name exec -exec sed -n 1p {} +",
        ] {
            assert!(detect(command).is_some(), "{command} should be detected");
        }
        // 引数の`ssh`より後ろに書かれたin-place編集のフラグも見る。
        assert_eq!(
            detect("perl -e 1 ssh -pi a.txt"),
            Some(Denial::InPlaceEdit {
                command: "perl".to_owned()
            }),
        );
    }

    #[test]
    fn detects_rejected_command_on_new_line() {
        assert!(detect("ls\nsed -n 1p a.txt").is_some());
    }

    #[test]
    fn detects_rejected_command_after_keyword() {
        assert!(detect("for f in *.hs; do awk 'NR == 1' \"$f\"; done").is_some());
        assert!(detect("if true; then sed -n 1p a.txt; fi").is_some());
    }

    #[test]
    fn detects_rejected_command_after_stderr_merge() {
        // `2>&1`の`&`はリダイレクト演算子の一部で、
        // その後ろのパイプの先がコマンド名の位置になる。
        assert!(detect("nix fmt 2>&1 | sed 's/x//'").is_some());
    }

    #[test]
    fn skips_rejected_command_name_as_argument() {
        // コマンド名の位置に無い単語は検索語などの引数。
        assert!(detect("grep -rn sed src/").is_none());
    }

    #[test]
    fn skips_rejected_command_name_in_message() {
        assert!(detect("git commit -m \"replace sed and awk\"").is_none());
        assert!(detect("git commit -m \"sed -i is rejected\"").is_none());
    }

    #[test]
    fn skips_rejected_command_name_in_grep_alternation() {
        // 引用符の中の`|`はパイプではなく検索パターンの一部。
        assert!(detect("grep -n 'foo\\|sed\\|awk' a.txt").is_none());
        assert!(detect("grep -n 'sed\\|awk' a.txt").is_none());
    }

    #[test]
    fn skips_rejected_command_name_in_jq_string() {
        assert!(detect("jq 'select(test(\"awk\"))' a.json").is_none());
    }

    #[test]
    fn skips_rejected_command_name_as_redirect_target() {
        assert!(detect("echo x > awk").is_none());
    }

    #[test]
    fn detects_grep_redirect_and_copy_back() {
        // 理由文に検出したコマンド名が載ることを完全比較で固定する。
        let command = concat!(
            "grep -v '^import Himari$' src/Main.hs > /tmp/tmp.hs ",
            "&& cp /tmp/tmp.hs src/Main.hs",
        );
        assert_eq!(
            detect(command),
            Some(Denial::FilterOutputToFile {
                command: "grep".to_owned()
            }),
        );
    }

    #[test]
    fn detects_every_filter_command_variant() {
        for name in ["grep", "egrep", "fgrep"] {
            let command = format!("{name} -v x a.txt > b.txt");
            assert_eq!(
                detect(&command),
                Some(Denial::FilterOutputToFile {
                    command: name.to_owned()
                }),
            );
        }
    }

    #[test]
    fn detects_grep_with_path_prefix() {
        // パス付きでも理由文にはコマンド名本体だけが載る。
        assert_eq!(
            detect("/usr/bin/grep -v x a.txt > b.txt"),
            Some(Denial::FilterOutputToFile {
                command: "grep".to_owned()
            }),
        );
    }

    #[test]
    fn detects_grep_append_redirect() {
        assert!(detect("grep -v x a.txt >> b.txt").is_some());
    }

    #[test]
    fn detects_grep_redirect_without_space() {
        assert!(detect("grep -v x a.txt >b.txt").is_some());
    }

    #[test]
    fn detects_grep_explicit_stdout_redirect() {
        assert!(detect("grep -v x a.txt 1> b.txt").is_some());
    }

    #[test]
    fn detects_grep_clobber_redirect() {
        assert!(detect("grep -v x a.txt >| b.txt").is_some());
    }

    #[test]
    fn detects_grep_both_output_redirect() {
        assert!(detect("grep -v x a.txt &> b.txt").is_some());
    }

    #[test]
    fn detects_grep_redirect_to_quoted_target() {
        assert!(detect("grep -v x a.txt > \"$tmp\"").is_some());
    }

    #[test]
    fn detects_grep_redirect_at_end_of_pipeline() {
        assert!(detect("cat a.txt | grep -v x > b.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_through_other_command_then_redirected() {
        // 別コマンドに通しても書き込まれる内容はgrepが作ったもの。
        assert!(detect("grep -v x a.txt | sort -u > b.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_into_tee() {
        assert!(detect("grep -v x a.txt | tee b.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_into_tee_with_flag() {
        assert!(detect("grep -v x a.txt | tee -a b.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_into_sponge() {
        assert!(detect("grep -v x a.txt | sponge a.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_into_tee_behind_prefix_command() {
        assert!(detect("grep -v x a.txt | sudo tee b.txt").is_some());
    }

    #[test]
    fn detects_grep_piped_into_redirected_compound_command() {
        // 複合コマンドに付いたリダイレクトも、パイプラインの後ろのコマンドのリダイレクト。
        let command = "grep -v x a.txt | while read -r line; do echo \"$line\"; done > b.txt";
        assert!(detect(command).is_some());
    }

    #[test]
    fn detects_grep_redirect_after_process_substitution() {
        // プロセス置換の中の`|`や`)`ではgrepのコマンドの終わりとみなさない。
        assert!(detect("grep -v x <(sort a.txt | uniq) > b.txt").is_some());
    }

    #[test]
    fn detects_grep_redirect_after_stderr_redirect() {
        assert!(detect("grep -v x a.txt 2>/dev/null > b.txt").is_some());
    }

    #[test]
    fn detects_grep_redirect_in_compound_command() {
        assert!(detect("cd src && grep -v x a.txt > b.txt").is_some());
    }

    #[test]
    fn detects_grep_redirect_after_file_name_ending_in_digit() {
        // `file2`の`2`はファイル記述子番号ではなく引数の一部なので、
        // 直後の`>`は標準出力のリダイレクトになる。
        assert!(detect("grep -v x file2>b.txt").is_some());
    }

    #[test]
    fn skips_grep_read_only() {
        assert!(detect("grep -rn foo src/").is_none());
    }

    #[test]
    fn skips_greater_than_in_grep_pattern() {
        // 引用符の中の`>`はリダイレクトではなく検索パターン。
        assert!(detect("grep -n 'a > b' a.txt").is_none());
        assert!(detect("grep -n \"a > b\" a.txt").is_none());
    }

    #[test]
    fn skips_grep_redirect_to_dev_null() {
        assert!(detect("grep -q x a.txt > /dev/null").is_none());
    }

    #[test]
    fn skips_grep_stderr_redirect() {
        assert!(detect("grep -rn x src/ 2> err.log").is_none());
    }

    #[test]
    fn skips_grep_fd_duplication() {
        assert!(detect("grep -rn x src/ >&2").is_none());
    }

    #[test]
    fn skips_grep_stderr_merge() {
        assert!(detect("grep -rn x src/ 2>&1 | head").is_none());
    }

    #[test]
    fn skips_redirect_of_other_command_after_grep() {
        // grepのコマンドの終わり以降のリダイレクトは別コマンドのもの。
        assert!(detect("grep -q x a.txt && echo done > log.txt").is_none());
    }

    #[test]
    fn skips_grep_piped_to_other_command() {
        assert!(detect("grep -rn x src/ | sort -u").is_none());
    }

    #[test]
    fn skips_grep_piped_into_tee_to_special_file() {
        assert!(detect("grep -rn x src/ | tee /dev/stderr | wc -l").is_none());
    }

    #[test]
    fn skips_redirect_after_or_operator() {
        assert!(detect("grep -q x a.txt || echo failed > log.txt").is_none());
    }

    #[test]
    fn skips_grep_inside_command_substitution() {
        // `$(...)`の外のリダイレクトはgrepではなく`echo`のもの。
        assert!(detect("echo \"$(grep x a.txt)\" > b.txt").is_none());
    }

    #[test]
    fn skips_redirect_of_grep_used_as_argument() {
        // コマンド名の位置に無いgrepは対象外。
        assert!(detect("echo grep > b.txt").is_none());
    }

    #[test]
    fn detects_cat_heredoc_file_creation() {
        assert_eq!(
            detect("cat > a.txt <<'EOF'\nhello\nEOF"),
            Some(Denial::HeredocFile),
        );
    }

    #[test]
    fn detects_cat_heredoc_with_redirect_after_marker() {
        assert!(detect("cat <<'EOF' > a.txt\nhello\nEOF").is_some());
    }

    #[test]
    fn detects_cat_heredoc_append() {
        assert!(detect("cat >> a.txt <<EOF\nhello\nEOF").is_some());
    }

    #[test]
    fn detects_cat_heredoc_with_tab_stripping() {
        assert!(detect("cat <<-EOF > a.txt\n\thello\nEOF").is_some());
    }

    #[test]
    fn detects_cat_herestring() {
        assert!(detect("cat <<< 'hello' > a.txt").is_some());
    }

    #[test]
    fn detects_cat_heredoc_piped_into_tee() {
        assert!(detect("cat <<'EOF' | tee a.txt\nhello\nEOF").is_some());
    }

    #[test]
    fn detects_cat_heredoc_in_compound_command() {
        assert!(detect("mkdir -p d && cat > d/a.txt <<'EOF'\nhello\nEOF").is_some());
    }

    #[test]
    fn detects_cat_heredoc_with_path_prefix() {
        assert!(detect("/bin/cat > a.txt <<'EOF'\nhello\nEOF").is_some());
    }

    #[test]
    fn skips_cat_heredoc_without_file_output() {
        assert!(detect("cat <<'EOF'\nhello\nEOF").is_none());
    }

    #[test]
    fn skips_cat_heredoc_in_command_substitution() {
        // コミットメッセージを渡すためのよくある書き方はファイルを作らない。
        assert!(detect("git commit -m \"$(cat <<'EOF'\nfeat: x\nEOF\n)\"").is_none());
    }

    #[test]
    fn skips_cat_heredoc_piped_to_other_command() {
        assert!(detect("cat <<'EOF' | gh pr comment 1 --body-file -\nhello\nEOF").is_none());
    }

    #[test]
    fn skips_cat_heredoc_to_dev_null() {
        assert!(detect("cat > /dev/null <<'EOF'\nhello\nEOF").is_none());
    }

    #[test]
    fn skips_cat_file_redirect_without_heredoc() {
        // ヒアドキュメントを使わないファイルの連結は対象外。
        assert!(detect("cat a.txt b.txt > c.txt").is_none());
    }

    #[test]
    fn skips_heredoc_of_piped_command_after_cat() {
        // パイプの後ろのコマンドのヒアドキュメントはcat自身の入力ではない。
        assert!(detect("cat a.txt | diff - <(cat <<'EOF'\nx\nEOF\n) > d.txt").is_none());
    }

    #[test]
    fn skips_heredoc_marker_inside_quotes() {
        assert!(detect("cat a.txt \"<<EOF\" > b.txt").is_none());
    }

    #[test]
    fn skips_flag_of_other_command() {
        assert!(detect("perl -ne 'print' a.txt && grep -i foo b.txt").is_none());
    }

    #[test]
    fn skips_flag_of_command_on_next_line() {
        assert!(detect("perl -ne 'print' a.txt\ngrep -i foo b.txt").is_none());
    }

    #[test]
    fn skips_python_script_execution() {
        assert!(detect("python3 script.py").is_none());
    }

    #[test]
    fn skips_python_read_only_oneliner() {
        assert!(detect("python3 -c \"print(open('config.json').read())\"").is_none());
    }

    #[test]
    fn skips_python_open_with_filename_starting_with_mode_letter() {
        assert!(detect("python3 -c \"print(open('albums.json').read())\"").is_none());
    }

    #[test]
    fn skips_node_script_execution() {
        assert!(detect("node build.js").is_none());
    }

    #[test]
    fn skips_write_pattern_without_interpreter() {
        assert!(detect("grep -r 'writeFileSync' src/").is_none());
    }

    #[test]
    fn skips_word_containing_command_name() {
        assert!(detect("parsedump -i input.bin").is_none());
    }

    #[test]
    fn skips_command_inside_quotes() {
        // 引用符の中は1つの引数で、`;`の後ろに書かれていてもコマンドではない。
        assert!(detect("echo \"sed -i\"").is_none());
        assert!(detect("echo \"a; sed -i x\"").is_none());
        assert!(detect("echo 'a && grep -v x a.txt > b.txt'").is_none());
    }

    #[test]
    fn skips_interpreter_name_inside_quotes() {
        // 引用符の中の処理系の名前は引数の一部なので、ワンライナーとはみなさない。
        assert!(detect("git commit -m \"reject node writeFileSync one-liners\"").is_none());
    }

    #[test]
    fn detects_combined_flag_containing_i_as_false_positive() {
        // `i`を含む結合フラグは読み取り専用でも誤検知として検出される。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert!(detect("perl -Mstrict -e 'print 1'").is_some());
    }

    #[test]
    fn detects_filename_matching_mode_letter_as_false_positive() {
        // ファイル名がモード文字そのものの場合は読み取りでも誤検知として検出される。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert!(detect("python3 -c \"print(open('a').read())\"").is_some());
    }

    #[test]
    fn detects_write_pattern_in_other_command_as_false_positive() {
        // 書き込みパターンの探索はコマンド文字列全体に対して行うため、
        // 別コマンド側の文字列でも誤検知として検出される。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert!(detect("rg 'File.write' src/ && ruby -e 'puts 1'").is_some());
    }

    #[test]
    fn skips_unrelated_command() {
        assert!(detect("ls -la").is_none());
    }

    #[test]
    fn skips_empty() {
        assert!(detect("").is_none());
    }
}
