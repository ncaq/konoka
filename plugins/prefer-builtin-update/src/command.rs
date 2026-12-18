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
const WRAPPERS: [Wrapper; 13] = [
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
            } else if wrapper.value_options.contains(&word) {
                index += 2;
            } else if word.starts_with('-') || is_assignment(word) {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// コマンド文字列を空白で区切った単語の並び。
    fn words(command: &str) -> Vec<String> {
        command.split(' ').map(str::to_owned).collect()
    }

    /// 実行されるコマンドの名前の一覧。
    fn commands(command: &str) -> Vec<String> {
        let words = words(command);
        command_positions(&words)
            .into_iter()
            .map(|position| words[position].clone())
            .collect()
    }

    #[test]
    fn takes_first_word_as_command() {
        assert_eq!(commands("sed -n 1p a.txt"), ["sed"]);
        assert_eq!(commands("/usr/bin/sed -n 1p a.txt"), ["/usr/bin/sed"]);
    }

    #[test]
    fn ignores_command_name_as_argument() {
        assert_eq!(commands("grep -rn sed src/"), ["grep"]);
        assert_eq!(commands("echo sudo sed"), ["echo"]);
    }

    #[test]
    fn follows_every_wrapper() {
        for wrapper in WRAPPERS {
            let operands = "1 ".repeat(wrapper.operands);
            let command = format!("{} {operands}sed -n 1p", wrapper.name);
            assert_eq!(commands(&command), ["sed"], "{command}");
            // ラッパーへのオプションは読み飛ばす。
            let command = format!("{} --flag -x {operands}sed -n 1p", wrapper.name);
            assert_eq!(commands(&command), ["sed"], "{command}");
            // 値を取るオプションの値を、実行するコマンドと取り違えない。
            for option in wrapper.value_options {
                let command = format!("{} {option} value {operands}sed -n 1p", wrapper.name);
                assert_eq!(commands(&command), ["sed"], "{command}");
            }
        }
    }

    #[test]
    fn follows_wrapper_with_path() {
        assert_eq!(commands("/usr/bin/sudo -u root sed -n 1p"), ["sed"]);
    }

    #[test]
    fn follows_nested_wrappers() {
        assert_eq!(
            commands("sudo -u root env LC_ALL=C timeout 60 sed -n 1p"),
            ["sed"]
        );
    }

    #[test]
    fn skips_assignments_after_wrapper() {
        assert_eq!(commands("env LC_ALL=C FOO=1 sed -n 1p"), ["sed"]);
    }

    #[test]
    fn follows_wrapper_after_end_of_options() {
        assert_eq!(commands("sudo -- sed -n 1p"), ["sed"]);
        // オプション終端の後ろでも、コマンドより前に取る引数は読み飛ばす。
        assert_eq!(commands("timeout -- 60 sed -n 1p"), ["sed"]);
    }

    #[test]
    fn takes_attached_option_value_as_option() {
        assert_eq!(commands("xargs -n1 -I{} sed -n 1p {}"), ["sed"]);
        assert_eq!(commands("sudo --user=root sed -n 1p"), ["sed"]);
        assert_eq!(commands("stdbuf -oL sed -n 1p"), ["sed"]);
    }

    #[test]
    fn takes_other_command_behind_wrapper() {
        // ラッパーが実行するコマンドの引数は、実行されるコマンドではない。
        assert_eq!(commands("sudo docker rm sed"), ["docker"]);
        assert_eq!(commands("timeout 60 grep sed a.txt"), ["grep"]);
    }

    #[test]
    fn returns_nothing_for_wrapper_without_command() {
        assert_eq!(commands("xargs"), Vec::<String>::new());
        assert_eq!(commands("sudo -u root"), Vec::<String>::new());
        assert_eq!(commands("timeout 60"), Vec::<String>::new());
    }

    #[test]
    fn follows_find_exec() {
        assert_eq!(
            commands("find . -name *.hs -exec sed -n 1p {} ;"),
            ["find", "sed"],
        );
        for option in FIND_EXEC_OPTIONS {
            let command = format!("find . {option} sed -n 1p {{}} +");
            assert_eq!(commands(&command), ["find", "sed"], "{command}");
        }
        // `-exec`の後ろがラッパーなら、その先を辿る。
        assert_eq!(
            commands("find . -exec sudo -u root sed -n 1p {} ;"),
            ["find", "sed"],
        );
        assert_eq!(
            commands("sudo find . -exec sed -n 1p {} ;"),
            ["find", "sed"]
        );
    }

    #[test]
    fn returns_nothing_for_empty_words() {
        assert_eq!(command_positions(&[]), Vec::<usize>::new());
    }
}
