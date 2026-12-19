//! 単純コマンドの単語の並びから、実際に実行されるコマンドを求める解釈のテスト。
//!
//! 実行されるコマンドの名前の位置にある時だけ拒否される`sed -n 1p`と、
//! 位置を問わず単語が残っていれば拒否される`sed -i`を目印にして、
//! どの単語が実行されるコマンドとして扱われたのかを観測する。

mod common;

use common::*;

/// 引数として受け取った別のコマンドを実行するコマンドと、
/// 値を次の単語に取るオプションと、コマンドより前に取るオプション以外の引数の数。
#[rustfmt::skip]
const WRAPPERS: [(&str, &[&str], usize); 14] = [
    ("env", &["-u", "--unset", "-C", "--chdir"], 0),
    (
        "sudo",
        &[
            "-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt",
            "-C", "--close-from", "-D", "--chdir", "-R", "--chroot",
            "-T", "--command-timeout", "-r", "--role", "-t", "--type", "-U", "--other-user",
        ],
        0,
    ),
    ("doas", &["-u", "-C"], 0),
    ("command", &[], 0),
    ("builtin", &[], 0),
    ("exec", &["-a"], 0),
    ("nice", &["-n", "--adjustment"], 0),
    ("nohup", &[], 0),
    // 単に`time`と書くとbashの予約語になり、後ろはオプションごと別のコマンドになるので、
    // パス付きで書いてコマンドとしての`time`を辿る。
    ("/usr/bin/time", &["-f", "--format", "-o", "--output"], 0),
    ("timeout", &["-s", "--signal", "-k", "--kill-after"], 1),
    (
        "xargs",
        &[
            "-I", "-n", "--max-args", "-P", "--max-procs", "-L", "--max-lines",
            "-s", "--max-chars", "-d", "--delimiter", "-a", "--arg-file", "-E",
        ],
        0,
    ),
    ("stdbuf", &["-i", "--input", "-o", "--output", "-e", "--error"], 0),
    ("busybox", &[], 0),
    ("watch", &["-n", "--interval", "-q", "--equexit"], 0),
];

/// findで後ろにコマンドを取るオプション。
const FIND_EXEC_OPTIONS: [&str; 4] = ["-exec", "-execdir", "-ok", "-okdir"];

/// `command`の実行されるコマンドがsedとして拒否されることを確かめる。
fn assert_runs_sed(command: &str) {
    assert_eq!(check(command), sed_or_awk(false), "{command}");
}

#[test]
fn takes_first_word_as_command() {
    assert_runs_sed("sed -n 1p a.txt");
    assert_runs_sed("/usr/bin/sed -n 1p a.txt");
}

#[test]
fn ignores_command_name_as_argument() {
    assert_eq!(check("grep -rn sed src/"), Outcome::Pass);
    assert_eq!(check("echo sudo sed"), Outcome::Pass);
}

#[test]
fn follows_every_wrapper() {
    for (wrapper, value_options, operands) in WRAPPERS {
        let operands = "1 ".repeat(operands);
        assert_runs_sed(&format!("{wrapper} {operands}sed -n 1p"));
        // ラッパーへのオプションは読み飛ばす。
        assert_runs_sed(&format!("{wrapper} --flag -x {operands}sed -n 1p"));
        // 値を取るオプションの値を、実行するコマンドと取り違えない。
        for option in value_options {
            assert_runs_sed(&format!("{wrapper} {option} value {operands}sed -n 1p"));
        }
    }
}

/// 値を次の単語に取るオプションのうち、1文字の短いオプションの文字。
fn short_value_options(value_options: &[&'static str]) -> Vec<&'static str> {
    value_options
        .iter()
        .filter(|option| option.len() == 2)
        .map(|option| &option[1..])
        .collect()
}

#[test]
fn skips_value_of_combined_short_option() {
    // 短いオプションは結合して書ける。値を取るオプションが最後にあれば、値は次の単語にある。
    assert_runs_sed("sudo -Hu www-data sed -n 1p a");
    assert_runs_sed("sudo -iu postgres sed -n 1p a");
    assert_runs_sed("xargs -tn 1 sed -n 1p");
    for (wrapper, value_options, operands) in WRAPPERS {
        let operands = "1 ".repeat(operands);
        for letter in short_value_options(value_options) {
            assert_runs_sed(&format!("{wrapper} -z{letter} value {operands}sed -n 1p"));
        }
    }
}

#[test]
fn takes_rest_of_combined_short_option_as_value() {
    // 値を取るオプションの後ろに文字が続いていれば、それが値で、次の単語は値ではない。
    // `-uroot`の末尾の`t`を、値を取る`-t`と取り違えない。
    assert_runs_sed("sudo -uroot sed -n 1p a");
    assert_runs_sed("xargs -n1 sed -n 1p");
    for (wrapper, value_options, operands) in WRAPPERS {
        let operands = "1 ".repeat(operands);
        let letters = short_value_options(value_options);
        for letter in &letters {
            for value in &letters {
                assert_runs_sed(&format!("{wrapper} -{letter}{value} {operands}sed -n 1p"));
            }
        }
    }
}

#[test]
fn follows_wrapper_with_path() {
    assert_runs_sed("/usr/bin/sudo -u root sed -n 1p");
}

#[test]
fn follows_nested_wrappers() {
    assert_runs_sed("sudo -u root env LC_ALL=C timeout 60 sed -n 1p");
}

#[test]
fn skips_assignments_after_wrapper() {
    assert_runs_sed("env LC_ALL=C FOO=1 sed -n 1p");
}

#[test]
fn follows_wrapper_after_end_of_options() {
    assert_runs_sed("sudo -- sed -n 1p");
    // オプション終端の後ろでも、コマンドより前に取る引数は読み飛ばす。
    assert_runs_sed("timeout -- 60 sed -n 1p");
}

#[test]
fn takes_attached_option_value_as_option() {
    assert_runs_sed("xargs -n1 -I{} sed -n 1p {}");
    assert_runs_sed("sudo --user=root sed -n 1p");
    assert_runs_sed("stdbuf -oL sed -n 1p");
}

#[test]
fn takes_other_command_behind_wrapper() {
    // ラッパーが実行するコマンドの引数は、実行されるコマンドではない。
    assert_eq!(check("sudo docker rm sed"), Outcome::Pass);
    assert_eq!(check("timeout 60 grep sed a.txt"), Outcome::Pass);
}

#[test]
fn accepts_wrapper_without_command() {
    // 実行されるコマンドが書かれていないラッパーも、失敗せずに検査を終える。
    for command in ["xargs", "sudo -u root", "timeout 60", "sudo --"] {
        assert_eq!(check(command), Outcome::Pass, "{command}");
    }
}

#[test]
fn follows_find_exec() {
    assert_runs_sed("find . -name '*.hs' -exec sed -n 1p {} ';'");
    for option in FIND_EXEC_OPTIONS {
        assert_runs_sed(&format!("find . {option} sed -n 1p {{}} +"));
    }
    // `-exec`の後ろがラッパーなら、その先を辿る。
    assert_runs_sed("find . -exec sudo -u root sed -n 1p {} ';'");
    assert_runs_sed("sudo find . -exec sed -n 1p {} ';'");
}

#[test]
fn accepts_command_without_words() {
    // リダイレクトだけのコマンドは単語を持たない。
    assert_eq!(check("> a.txt"), Outcome::Pass);
}

#[test]
fn cuts_words_after_ssh() {
    // `ssh`より後ろはリモートで実行されるので、in-place編集のフラグも検査しない。
    for command in [
        "ssh host sed -i s/a/b/ a",
        "ssh -p 22 host sed -i s/a/b/ a",
        "/usr/bin/ssh host sed -i s/a/b/ a",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command}");
    }
}

#[test]
fn cuts_words_after_ssh_behind_wrapper() {
    for command in [
        "timeout 60 ssh host sed -i s/a/b/ a",
        "sudo -u root ssh host sed -i s/a/b/ a",
        "find . -exec ssh host sed -i s/a/b/ {} ';'",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command}");
    }
}

#[test]
fn cuts_words_after_remote_subcommand() {
    for command in [
        "docker exec app sed -i s/a/b/ a",
        "docker compose exec web sed -i s/a/b/ a",
        "podman exec -it app sed -i s/a/b/ a",
        "kubectl -n ns exec pod -- sed -i s/a/b/ a",
        "gh codespace ssh -c name -- sed -i s/a/b/ a",
        "sudo docker exec app sed -i s/a/b/ a",
    ] {
        assert_eq!(check(command), Outcome::Pass, "{command}");
    }
}

#[test]
fn keeps_words_without_remote_subcommand() {
    // `exec`以外のサブコマンドへの引数は、手元の環境で意味を持つ単語として残す。
    assert_runs_sed("exec sed -n 1p a");
    for command in [
        "docker run --rm app sed -i s/a/b/ a",
        "docker build -t app sed -i x",
        "gh pr view sed -i x",
    ] {
        assert_eq!(check(command), sed_or_awk(true), "{command}");
    }
}

#[test]
fn keeps_words_after_argument_named_like_remote_command() {
    // 引数として書かれた`ssh`や`docker`は、実行されるコマンドではない。
    assert_eq!(
        check("find /etc/ssh -name '*.conf' -exec sed -i s/a/b/ {} +"),
        sed_or_awk(true),
    );
    assert_runs_sed("find . -name ssh -exec sed -n 1p {} +");
    assert_eq!(check("sudo -u ssh sed -i s/a/b/ f"), sed_or_awk(true));
    assert_runs_sed("find /var/lib/docker -name exec -exec sed -n 1p {} +");
    // 後ろの単語が残っていれば、そこにあるin-place編集のフラグも検査する。
    for command in [
        "grep -rn ssh src/ sed -i x",
        "ls /usr/bin/ssh sed -i x",
        "which docker exec sed -i x",
    ] {
        assert_eq!(check(command), sed_or_awk(true), "{command}");
    }
}
