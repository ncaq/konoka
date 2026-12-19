//! インラインスクリプトの即座実行の検出ロジック。
//!
//! `python3 -c`や`node -e`のように、
//! スクリプトの本文をコマンドラインや標準入力で処理系へ直接渡す実行を検出する。
//! ファイルへ書き込むかどうかは問わない。

use crate::command::basename;
use crate::denial::Denial;
use crate::interpreter::{Interpreter, interpreter_of};
use crate::shell::Script;

/// スクリプト処理系のコマンドラインの文法。
///
/// どのフラグがスクリプトの本文を取り、
/// どのフラグが値を取るのかを処理系ごとに持つ。
/// 値を取るフラグを知らないと、
/// `python3 -W ignore -c ...`の`ignore`をスクリプトファイルと取り違えるため。
#[derive(Debug)]
struct Syntax {
    /// スクリプトの本文を取る短いフラグと、理由文に載せる表記。
    inline_short: &'static [(char, &'static str)],
    /// スクリプトの本文を取る長いフラグ。
    inline_long: &'static [&'static str],
    /// 実行するモジュールを取る短いフラグ。
    /// これより後ろはモジュールへの引数なので本文を取るフラグは現れない。
    module_short: &'static str,
    /// 値を取る短いフラグ。値は直後に繋げても次の単語に分けても書ける。
    value_short: &'static str,
    /// 値を直後に繋げて書く短いフラグ。結合フラグの残りは値なので読み飛ばす。
    attached_short: &'static str,
    /// 値を次の単語に取る長いフラグ。
    value_long: &'static [&'static str],
}

const PYTHON: Syntax = Syntax {
    inline_short: &[('c', "-c")],
    inline_long: &[],
    module_short: "m",
    value_short: "WX",
    attached_short: "",
    value_long: &["--check-hash-based-pycs"],
};

/// Node.jsと、同じ形のフラグを持つBunやtsxなどで共有する。
const JAVASCRIPT: Syntax = Syntax {
    inline_short: &[('e', "-e"), ('p', "-p")],
    inline_long: &["--eval", "--print"],
    module_short: "",
    value_short: "rC",
    attached_short: "",
    #[rustfmt::skip]
    value_long: &[
        "--require", "--import", "--loader", "--experimental-loader", "--conditions",
        "--env-file", "--preload", "--cwd", "--tsconfig", "--project",
    ],
};

const RUBY: Syntax = Syntax {
    inline_short: &[('e', "-e")],
    inline_long: &[],
    module_short: "",
    value_short: "rICE",
    attached_short: "FKTWx0",
    value_long: &[],
};

const PERL: Syntax = Syntax {
    inline_short: &[('e', "-e"), ('E', "-E")],
    inline_long: &[],
    module_short: "",
    value_short: "I",
    attached_short: "MmFxidDVC",
    value_long: &[],
};

/// 処理系のコマンドラインがスクリプトをどこから取るか。
#[derive(Debug, PartialEq, Eq)]
enum Invocation {
    /// コマンドラインの引数として本文を取る。中身は理由文に載せるフラグの表記。
    Inline(&'static str),
    /// `-`の指定で標準入力から本文を読む。
    Stdin,
    /// スクリプトファイルもモジュールも指定が無い。標準入力が繋がっていればそこから本文を読む。
    NoScript,
    /// スクリプトファイルやモジュールを実行する。
    Script,
}

/// 単語が指すスクリプト処理系。
#[derive(Debug)]
struct Target<'s> {
    /// 理由文に載せる処理系の名前。
    name: &'s str,
    interpreter: Interpreter,
    /// `nixpkgs#python3`のようなflakeの参照として書かれている。
    flake_reference: bool,
}

/// 引用符を外した単語がスクリプト処理系を指していればそれを返す。
///
/// コマンド名の位置にあるかは問わない。
/// `timeout 5 python3 -c`や`uv run python -c`のように、
/// 処理系を別のコマンド越しに起動する書き方が無数にあるため。
///
/// `nix run nixpkgs#python3 -- -c ...`のようなflakeの参照は、
/// `#`の後ろの属性名で判定する。
/// 属性名は`nodejs_22`や`python313`のようにバージョンが付くことがあるので、
/// 末尾の数字と`_`は無視する。
fn interpreter_word(word: &str) -> Option<Target<'_>> {
    if let Some((_, attribute)) = word.rsplit_once('#') {
        let base = attribute.trim_end_matches(|c: char| c.is_ascii_digit() || c == '_');
        return interpreter_of(base).map(|interpreter| Target {
            name: attribute,
            interpreter,
            flake_reference: true,
        });
    }
    let name = basename(word);
    interpreter_of(name).map(|interpreter| Target {
        name,
        interpreter,
        flake_reference: false,
    })
}

/// フラグでスクリプトの本文を取る処理系への引数を分類する。
///
/// 最初に現れたフラグでない単語はスクリプトファイルで、
/// それより後ろはスクリプトへの引数なので見ない。
/// `python3 script.py -c config.toml`の`-c`を本文を取るフラグと取り違えないようにするため。
///
/// 短いフラグは`perl -ne`や`python3 -Ic`のように結合して書けるので1文字ずつ見る。
fn classify_flagged(syntax: &Syntax, args: &[&str]) -> Invocation {
    let mut args = args.iter().copied();
    while let Some(arg) = args.next() {
        if arg == "-" {
            return Invocation::Stdin;
        }
        if arg == "--" {
            // フラグの終わり。次の単語がスクリプトファイルで、無ければ標準入力から読む。
            return match args.next() {
                None => Invocation::NoScript,
                Some("-") => Invocation::Stdin,
                Some(_) => Invocation::Script,
            };
        }
        if arg.starts_with("--") {
            let (name, attached_value) = match arg.split_once('=') {
                Some((name, _)) => (name, true),
                None => (arg, false),
            };
            if let Some(flag) = syntax.inline_long.iter().find(|flag| **flag == name) {
                return Invocation::Inline(flag);
            }
            if !attached_value && syntax.value_long.contains(&name) {
                args.next();
            }
            continue;
        }
        let Some(cluster) = arg.strip_prefix('-') else {
            return Invocation::Script;
        };
        for (i, c) in cluster.char_indices() {
            if let Some((_, flag)) = syntax.inline_short.iter().find(|(short, _)| *short == c) {
                return Invocation::Inline(flag);
            }
            if syntax.module_short.contains(c) {
                return Invocation::Script;
            }
            if syntax.value_short.contains(c) {
                if cluster[i + c.len_utf8()..].is_empty() {
                    args.next();
                }
                break;
            }
            if syntax.attached_short.contains(c) {
                break;
            }
        }
    }
    Invocation::NoScript
}

/// 処理系への引数を分類する。
fn classify(interpreter: Interpreter, args: &[&str]) -> Invocation {
    match interpreter {
        Interpreter::Python => classify_flagged(&PYTHON, args),
        Interpreter::JavaScript => classify_flagged(&JAVASCRIPT, args),
        Interpreter::Ruby => classify_flagged(&RUBY, args),
        Interpreter::Perl => classify_flagged(&PERL, args),
        // Denoはフラグではなくサブコマンドでスクリプトの本文を取る。
        Interpreter::Deno => match args.iter().find(|arg| !arg.starts_with('-')) {
            Some(&"eval") => Invocation::Inline("eval"),
            _ => Invocation::Script,
        },
    }
}

/// flakeの参照として書かれた処理系への引数を分類する。
///
/// `nix run nixpkgs#python3 -- -c ...`のように、
/// 処理系への引数は`--`の後ろに書かれる。
/// `--`が無い場合は、
/// `nix shell nixpkgs#python3 -c python3 script.py`のように別のコマンドを取る形と区別するため、
/// フラグ以外の単語が続いていればスクリプトの実行とみなす。
fn classify_flake_reference(interpreter: Interpreter, args: &[&str]) -> Invocation {
    match args.iter().position(|arg| *arg == "--") {
        Some(separator) => classify(interpreter, &args[separator + 1..]),
        None if args.iter().all(|arg| arg.starts_with('-')) => Invocation::NoScript,
        None => Invocation::Script,
    }
}

/// 解析したコマンド文字列からインラインスクリプトの即座実行を検出する。
///
/// 検出した場合は拒否する操作の種類を返し、
/// 検出しなければ`None`を返す。
///
/// 以下のいずれかを即座実行とみなす。
///
/// - `python3 -c`や`node -e`のようにスクリプトの本文を引数で渡している
/// - `python3 -`のように標準入力から本文を読むことを明示している
/// - スクリプトファイルの指定が無く、ヒアドキュメントかパイプが標準入力に繋がっている
///
/// `python3 script.py`や`python3 -m pytest`のような、
/// スクリプトファイルやモジュールの実行は対象外。
///
/// 処理系への引数は、同じ単純コマンドの中で処理系の名前より後ろにある単語。
/// パイプが標準入力に繋がっているとみなすのは、
/// 処理系がパイプの後ろのコマンドのコマンド名である場合だけ。
/// `git log | grep python`の`python`のような引数を取り違えないようにするため。
pub fn detect_inline_script(script: &Script) -> Option<Denial> {
    for (_, index, stage) in script.stages() {
        for (i, word) in stage.words.iter().enumerate() {
            let Some(target) = interpreter_word(word) else {
                continue;
            };
            let args: Vec<&str> = stage.words[i + 1..].iter().map(String::as_str).collect();
            let invocation = if target.flake_reference {
                classify_flake_reference(target.interpreter, &args)
            } else {
                classify(target.interpreter, &args)
            };
            let command = target.name.to_owned();
            let from_stdin = match invocation {
                Invocation::Inline(flag) => return Some(Denial::InlineScript { command, flag }),
                Invocation::Stdin => true,
                Invocation::NoScript => stage.reads_heredoc || (i == 0 && index > 0),
                Invocation::Script => false,
            };
            if from_stdin {
                return Some(Denial::StdinScript { command });
            }
        }
    }
    None
}
