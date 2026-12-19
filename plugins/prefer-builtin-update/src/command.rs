//! 単純コマンドの単語の並びの解釈。
//!
//! `sudo -u root sed -n 1p a`のように別のコマンド越しに実行されるコマンドについて、
//! どの単語が実際に実行されるコマンドの名前なのかを求める。

/// パス付きで書かれたコマンド名からコマンド名本体を取り出す。
pub(crate) fn basename(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or(word)
}

/// 引数として受け取った別のコマンドを実行するコマンド。
///
/// `sudo -u root sed`の`root`や`timeout 60 sed`の`60`を、
/// 実行されるコマンドと取り違えないように、コマンドより前に取る引数の形を持つ。
struct Wrapper {
    name: &'static str,
    /// 値を次の単語に取るオプション。
    value_options: &'static [&'static str],
    /// 実行するコマンドより前に取る、オプション以外の引数の数。
    operands: usize,
}

#[rustfmt::skip]
const WRAPPERS: [Wrapper; 14] = [
    Wrapper { name: "env", value_options: &["-u", "--unset", "-C", "--chdir"], operands: 0 },
    Wrapper {
        name: "sudo",
        value_options: &[
            "-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt",
            "-C", "--close-from", "-D", "--chdir", "-R", "--chroot",
            "-T", "--command-timeout", "-r", "--role", "-t", "--type", "-U", "--other-user",
        ],
        operands: 0,
    },
    Wrapper { name: "doas", value_options: &["-u", "-C"], operands: 0 },
    Wrapper { name: "command", value_options: &[], operands: 0 },
    Wrapper { name: "builtin", value_options: &[], operands: 0 },
    Wrapper { name: "exec", value_options: &["-a"], operands: 0 },
    Wrapper { name: "nice", value_options: &["-n", "--adjustment"], operands: 0 },
    Wrapper { name: "nohup", value_options: &[], operands: 0 },
    Wrapper { name: "time", value_options: &["-f", "--format", "-o", "--output"], operands: 0 },
    Wrapper {
        name: "timeout",
        value_options: &["-s", "--signal", "-k", "--kill-after"],
        operands: 1,
    },
    Wrapper {
        name: "xargs",
        value_options: &[
            "-I", "-n", "--max-args", "-P", "--max-procs", "-L", "--max-lines",
            "-s", "--max-chars", "-d", "--delimiter", "-a", "--arg-file", "-E",
        ],
        operands: 0,
    },
    Wrapper {
        name: "stdbuf",
        value_options: &["-i", "--input", "-o", "--output", "-e", "--error"],
        operands: 0,
    },
    Wrapper { name: "busybox", value_options: &[], operands: 0 },
    // `watch`は引数を繋げてシェルに渡すので、引用符で囲まずに書いた引数はコマンドとその引数になる。
    Wrapper {
        name: "watch",
        value_options: &["-n", "--interval", "-q", "--equexit"],
        operands: 0,
    },
];

/// findで後ろにコマンドを取るオプション。
const FIND_EXEC_OPTIONS: [&str; 4] = ["-exec", "-execdir", "-ok", "-okdir"];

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

/// ラッパーへのオプションが、値を次の単語に取るか。
///
/// 短いオプションは`sudo -Hu root`のように結合して書けるので、文字を前から順に見る。
/// 値を取るオプションの文字が最後にあれば、値は次の単語にある。
/// `-uroot`のように後ろに文字が続いていれば、それが値なので、次の単語は値ではない。
fn takes_next_word(wrapper: &Wrapper, option: &str) -> bool {
    if option.starts_with("--") {
        return wrapper.value_options.contains(&option);
    }
    let cluster = option.strip_prefix('-').unwrap_or(option);
    let value_option = cluster.char_indices().find(|(_, c)| {
        wrapper.value_options.iter().any(|option| {
            option
                .strip_prefix('-')
                .is_some_and(|name| name.chars().eq([*c]))
        })
    });
    value_option.is_some_and(|(index, c)| index + c.len_utf8() == cluster.len())
}

/// `start`番目の単語をコマンド名として、
/// `WRAPPERS`を辿った先で実際に実行されるコマンドの位置を返す。
///
/// ラッパーへのオプションと、値を取るオプションの値と、
/// `env LC_ALL=C sed`のような変数代入を読み飛ばす。
/// 実行されるコマンドが書かれていなければ`None`を返す。
fn executed_command(words: &[String], start: usize) -> Option<usize> {
    let mut index = start;
    loop {
        let name = basename(words.get(index)?);
        let Some(wrapper) = WRAPPERS.iter().find(|wrapper| wrapper.name == name) else {
            return Some(index);
        };
        let mut operands = wrapper.operands;
        index += 1;
        loop {
            let word = words.get(index)?.as_str();
            if word == "--" {
                // オプション終端。残りのオプション以外の引数の後ろが実行するコマンド。
                index += 1 + operands;
                break;
            } else if word.starts_with('-') {
                index += if takes_next_word(wrapper, word) { 2 } else { 1 };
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

/// 単純コマンドの単語のうち、実行されるコマンドの名前の位置を列挙する。
///
/// 先頭の単語から`WRAPPERS`を辿った先が、実行されるコマンドの名前になる。
/// `find -exec`の後ろの単語からも同じように辿る。
///
/// `if`や`while`のような予約語の後ろは、構文解析の時点で別のコマンドに分かれている。
pub(crate) fn command_positions(words: &[String]) -> Vec<usize> {
    let after_exec_options = words
        .iter()
        .enumerate()
        .filter(|(_, word)| FIND_EXEC_OPTIONS.contains(&word.as_str()))
        .map(|(index, _)| index + 1);
    let mut positions: Vec<usize> = std::iter::once(0)
        .chain(after_exec_options)
        .filter_map(|start| executed_command(words, start))
        .collect();
    positions.dedup();
    positions
}

/// サブコマンドで別の環境に入ってコマンドを実行するコマンドと、そのサブコマンド。
const REMOTE_SUBCOMMANDS: [(&str, &str); 4] = [
    ("docker", "exec"),
    ("podman", "exec"),
    ("kubectl", "exec"),
    ("gh", "ssh"),
];

/// 単純コマンドの単語のうち、手元の環境で意味を持つ単語の数を返す。
///
/// `ssh`より後ろと、`docker exec`などのサブコマンドより後ろは、
/// リモートやコンテナの中で実行されるコマンドになる。
/// そこにあるファイルは組み込みのツールで扱えず、
/// 拒否しても代わりの手段を案内できないので、検査の対象から外す。
///
/// 境界にするのは、実行されるコマンドの名前が`ssh`や`docker`である場合だけ。
/// `find /etc/ssh -exec sed ...`のパスや`find -name ssh`のオプションの値のような、
/// 引数として書かれた同じ名前を境界と取り違えないようにするため。
///
/// サブコマンドは、`docker compose exec`や`kubectl -n ns exec`のように、
/// コマンドの名前の直後にあるとは限らないので、後ろの単語から探す。
pub(crate) fn local_words(words: &[String]) -> usize {
    let boundary = command_positions(words).into_iter().find_map(|position| {
        let name = basename(&words[position]);
        if name == "ssh" {
            return Some(position);
        }
        let (_, subcommand) = REMOTE_SUBCOMMANDS
            .iter()
            .find(|(command, _)| *command == name)?;
        let offset = words[position + 1..]
            .iter()
            .position(|word| word == subcommand)?;
        Some(position + 1 + offset)
    });
    boundary.map_or(words.len(), |boundary| boundary + 1)
}
