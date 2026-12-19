//! `rm`コマンド書き換えロジック。

use crate::shell::{Script, Word, basename};
use std::collections::BTreeSet;
use std::ops::Range;

/// trash-cliがrm互換のために受理する短縮フラグの文字。
///
/// `trash --help`で確認できる`-r`/`-R`/`-f`/`-d`/`-i`/`-v`に対応する。
/// 結合形(`-rf`等)は全文字がこの集合に含まれれば許可する。
const COMPAT_SHORT: [char; 6] = ['r', 'R', 'f', 'd', 'i', 'v'];

/// trash-cliがrm互換のために受理する長形式フラグ。
///
/// rmの`--dir`はtrashが受理しないため含めない。
const COMPAT_LONG: [&str; 5] = [
    "--recursive",
    "--force",
    "--interactive",
    "--verbose",
    "--directory",
];

/// `rm`への引数に、trash-cliが受理しないフラグが含まれるか。
///
/// trash-cliはrm互換のため一部のフラグを受理するので、
/// 互換フラグだけなら書き換えても挙動が保たれる。
/// `-I`や`--no-preserve-root`のような非互換フラグが一つでもあれば書き換えを拒否する。
///
/// `--`(オプション終端)に達した時点で先行する引数は全て検査済みなので、
/// 以降はファイル名のみと判断して非互換なしを確定する。
fn has_incompatible_flag(args: &[Word]) -> bool {
    for arg in args.iter().map(|arg| arg.value.as_str()) {
        if arg == "--" {
            return false;
        } else if arg.starts_with("--") {
            if !COMPAT_LONG.contains(&arg) {
                return true;
            }
        } else if let Some(short) = arg.strip_prefix('-')
            && (short.is_empty() || !short.chars().all(|c| COMPAT_SHORT.contains(&c)))
        {
            return true;
        }
    }
    false
}

/// 引数として受け取った別のコマンドを実行するコマンド。
///
/// `sudo -u root rm foo`の`root`や`timeout 5 rm foo`の`5`を、
/// 実行されるコマンドと取り違えないように、コマンドより前に取る引数の形を持つ。
struct Wrapper {
    name: &'static str,
    /// 値を次の単語に取るオプション。
    value_options: &'static [&'static str],
    /// 付けると、後ろの引数をコマンドとして実行しなくなるオプション。
    ///
    /// `sudo -e rm`は`rm`というファイルを編集し、`sudo -l rm`は`rm`を実行できるかを表示する。
    /// `doas -C`は設定を検査するだけで、後ろに書いたコマンドは照合に使う。
    no_command_options: &'static [&'static str],
    /// 実行するコマンドより前に取る、オプション以外の引数の数。
    operands: usize,
}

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

/// ラッパーへのオプションが、実行されるコマンドの位置に与える影響。
enum WrapperOption {
    /// 値を取らないか、値を同じ単語の中に持つ。
    Flag,
    /// 次の単語を値として取る。
    TakesNextWord,
    /// 後ろの引数をコマンドとして実行しなくなる。
    RunsNoCommand,
}

/// `-`で始まる単語を、ラッパーへのオプションとして読む。
///
/// 短いオプションは`-Hu`のように結合して書けるので、文字を前から順に見る。
/// 値を取るオプションの文字より後ろは、`-uroot`のようにその値なので、オプションとして読まない。
/// 値を取るオプションの文字が最後にあれば、値は次の単語にある。
fn wrapper_option(wrapper: &Wrapper, option: &str) -> WrapperOption {
    if option.starts_with("--") {
        return if wrapper.no_command_options.contains(&option) {
            WrapperOption::RunsNoCommand
        } else if wrapper.value_options.contains(&option) {
            WrapperOption::TakesNextWord
        } else {
            WrapperOption::Flag
        };
    }
    let is_short = |options: &[&str], c: char| {
        options.iter().any(|option| {
            option
                .strip_prefix('-')
                .is_some_and(|name| name.chars().eq([c]))
        })
    };
    let cluster = option.strip_prefix('-').unwrap_or(option);
    for (index, c) in cluster.char_indices() {
        if is_short(wrapper.no_command_options, c) {
            return WrapperOption::RunsNoCommand;
        }
        if is_short(wrapper.value_options, c) {
            return if index + c.len_utf8() == cluster.len() {
                WrapperOption::TakesNextWord
            } else {
                WrapperOption::Flag
            };
        }
    }
    WrapperOption::Flag
}

/// 後ろに実行するコマンドを取るオプションと、それを持つコマンド。
const EXEC_OPTIONS: [(&str, &[&str]); 2] = [
    ("find", &["-exec", "-execdir", "-ok", "-okdir"]),
    ("fd", &["-x", "--exec", "-X", "--exec-batch"]),
];

/// `NAME=value`形式の変数代入か。
fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        let mut chars = name.chars();
        chars
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// `start`番目の単語をコマンド名として、
/// `WRAPPERS`を辿った先で実際に実行されるコマンドの位置を返す。
///
/// `sudo docker rm foo`の`docker`のように、
/// 実行されるコマンドが別にある場合は、その引数の`rm`を取り違えない。
/// 実行されるコマンドが書かれていない場合と、
/// `sudo -e`のようにコマンドを実行しないオプションが付いている場合は、`None`を返す。
fn executed_command(words: &[Word], start: usize) -> Option<usize> {
    let mut index = start;
    loop {
        let name = basename(&words.get(index)?.value);
        let Some(wrapper) = WRAPPERS.iter().find(|wrapper| wrapper.name == name) else {
            return Some(index);
        };
        let mut operands = wrapper.operands;
        index += 1;
        loop {
            let word = words.get(index)?.value.as_str();
            if word == "--" {
                // オプション終端。残りのオプション以外の引数の後ろが実行するコマンド。
                index += 1 + operands;
                break;
            } else if word.starts_with('-') {
                index += match wrapper_option(wrapper, word) {
                    WrapperOption::Flag => 1,
                    WrapperOption::TakesNextWord => 2,
                    WrapperOption::RunsNoCommand => return None,
                };
            } else if is_assignment(word) {
                index += 1;
            } else if operands > 0 {
                operands -= 1;
                index += 1;
            } else {
                break;
            }
        }
    }
}

/// 単純コマンドが実行する`rm`の位置を、`rm`自身から引数の終わりまでの範囲で列挙する。
///
/// コマンド名が`rm`の場合に加えて、
/// `sudo rm`のような`WRAPPERS`越しの実行と、
/// `find -exec rm`のような`EXEC_OPTIONS`越しの実行を対象にする。
/// `docker rm`や`echo rm`のような、別のコマンドへの引数としての`rm`は対象にしない。
///
/// 引用符やパスを付けずに`rm`と書かれた単語だけを対象にする。
/// `\rm`や`/bin/rm`は、別名や関数を避けて`rm`を実行する明示的な書き方なので書き換えない。
fn rm_invocations(words: &[Word]) -> Vec<Range<usize>> {
    let Some(command) = executed_command(words, 0) else {
        return Vec::new();
    };
    let Some(name) = words.get(command) else {
        return Vec::new();
    };
    let mut invocations = Vec::new();
    if name.raw == "rm" {
        invocations.push(command..words.len());
    }
    let name = basename(&name.value);
    let exec_options = EXEC_OPTIONS
        .iter()
        .find(|(command, _)| *command == name)
        .map_or(&[][..], |(_, options)| options);
    let mut index = command + 1;
    while let Some(word) = words.get(index) {
        if !exec_options.contains(&word.value.as_str()) {
            index += 1;
            continue;
        }
        // `find -exec`のコマンドは`;`か`+`で終わり、その後ろはfindの式に戻る。
        // コマンドの終わりまでは、`-exec`と書かれていてもそのコマンドへの引数。
        let start = index + 1;
        let end = words
            .iter()
            .enumerate()
            .skip(start)
            .find(|(_, word)| matches!(word.value.as_str(), ";" | "+"))
            .map_or(words.len(), |(end, _)| end);
        let Some(scope) = words.get(..end) else {
            break;
        };
        if let Some(executed) = executed_command(scope, start)
            && scope.get(executed).is_some_and(|word| word.raw == "rm")
        {
            invocations.push(executed..end);
        }
        index = end + 1;
    }
    invocations
}

/// 別のコマンドを続けたり埋め込んだりできる記号。
const SHELL_PUNCTUATION: [char; 10] = ['(', ')', '{', '}', '<', '>', ';', '&', '|', '`'];

/// コマンド全体が単独の`rm`の呼び出しだけで構成されているか。
///
/// 書き換えた結果を確認なしで承認してよいかの判定に使う。
/// 承認はコマンド全体に及ぶので、`rm`以外のコマンドを一緒に承認してしまわないように、
/// 先頭の語が`rm`で、別のコマンドを続けたり埋め込んだりできる記号と改行を含まない場合だけ`true`を返す。
///
/// 書き換えと違い、構文解析の結果は使わずに文字だけで判定する。
/// 構文解析はbashの文法で行うが、コマンドを実行するシェルはbashとは限らない。
/// 例えばzshは`rm *(e:'...':)`のglob修飾子の中のコードを実行するが、
/// bashの文法では括弧を含むただの単語に見える。
/// 文法の解釈の違いが確認なしの承認に繋がらないように、
/// どのシェルでも別のコマンドを書くのに必要な記号そのものを禁じる。
///
/// 引用符も解釈しないので、`rm 'a;b'`のように引数の中に記号があるだけの場合も`false`になる。
/// 承認しない側に倒れるだけなので許容する。
pub fn is_standalone_rm(command: &str) -> bool {
    // シェルが語の区切りとして扱う空白とタブだけを許し、改行などは別のコマンドの始まりとみなす。
    let is_harmless =
        |c: char| !SHELL_PUNCTUATION.contains(&c) && (!c.is_whitespace() || c == ' ' || c == '\t');
    let first_word = command.split([' ', '\t']).find(|word| !word.is_empty());
    first_word == Some("rm") && command.chars().all(is_harmless)
}

/// コマンド文字列に`rm`という語が含まれるか。
///
/// 構文解析できなかったコマンドが、書き換えの対象になりえたかの判定に使う。
/// 構文解析の結果を使えないので、空白と記号で区切っただけの語を見る。
pub fn mentions_rm(command: &str) -> bool {
    command
        .split(|c: char| c.is_whitespace() || SHELL_PUNCTUATION.contains(&c))
        .any(|word| word == "rm")
}

/// 解析したコマンド文字列の`rm`を`trash`へ書き換える。
///
/// `command`は解析する前のコマンド文字列で、
/// `rm`の単語だけを置き換えて、それ以外は1文字も変えない。
///
/// 書き換え対象でなければ`None`を返す。
/// 書き換えられない`rm`が1つでもあれば、他の`rm`も書き換えない。
/// 書き換えても`rm`が残り、コマンド全体が拒否されることに変わりがないため。
/// 構文解析できなかった部分がある場合も、そこに`rm`が残っているかもしれないので書き換えない。
pub fn rewrite(command: &str, script: &Script) -> Option<String> {
    if script.parse_error.is_some() {
        return None;
    }
    // 書き換える`rm`が始まる位置。
    // 今の`rm_invocations`は同じ`rm`を2回は返さないが、
    // 返されても同じ位置を2回置き換えないように、集合に集める。
    let mut starts = BTreeSet::new();
    for words in &script.commands {
        for invocation in rm_invocations(words) {
            let (rm, args) = words.get(invocation)?.split_first()?;
            if has_incompatible_flag(args) {
                return None;
            }
            // 入れ子のバッククォートの中のように、位置を特定できない`rm`は書き換えられない。
            starts.insert(rm.span.as_ref()?.start);
        }
    }
    if starts.is_empty() {
        return None;
    }
    replace_rm(command, &starts)
}

/// `starts`の位置から始まる`rm`を、全て`trash`に置き換える。
///
/// 位置の正しさを前提にしない。
/// `rm`ではない位置が1つでもあれば、パニックせずに`None`を返す。
/// 範囲の外や、文字の途中を指す位置も同じ。
fn replace_rm(command: &str, starts: &BTreeSet<usize>) -> Option<String> {
    let mut rewritten = command.to_owned();
    // 後ろの`rm`から順に置き換えるので、まだ置き換えていない前の`rm`の位置はずれない。
    for &start in starts.iter().rev() {
        let span = start..start.checked_add("rm".len())?;
        // 置き換える直前に`rm`であることを確かめた範囲にしか書き込まない。
        if rewritten.get(span.clone()) != Some("rm") {
            return None;
        }
        rewritten.replace_range(span, "trash");
    }
    Some(rewritten)
}
