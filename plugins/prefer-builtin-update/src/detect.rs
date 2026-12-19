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
