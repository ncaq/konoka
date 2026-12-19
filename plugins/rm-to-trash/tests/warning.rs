//! 構文解析できなかったコマンドについて、ユーザに警告するかどうかの検証。

mod common;

use common::{is_silent, output_json, warning};
use serde_json::json;

#[test]
fn warning_contains_only_system_message() {
    let value = output_json("rm \"unterminated").expect("should warn");
    let message = value["systemMessage"]
        .as_str()
        .expect("systemMessage should be a string");
    assert!(
        message.starts_with(
            "rm-to-trashはこのBashコマンドを構文解析できなかったので、`rm`を`trash`へ書き換えていません: "
        ),
        "unexpected message: {message}",
    );
    // 書き換えや承認の判断を含めると、元のコマンドが通常の承認フローを通らなくなる。
    assert_eq!(value, json!({ "systemMessage": message }));
}

#[test]
fn warns_about_unparsable_command_mentioning_rm() {
    for command in [
        "rm \"unterminated",
        "{rm a;}",
        "echo $(rm a",
        "ls \"unterminated\nrm",
    ] {
        assert!(warning(command).is_some(), "{command}");
    }
}

#[test]
fn stays_silent_for_unparsable_command_without_rm() {
    // `rm`という語を含まないコマンドは、解析できても書き換えないので警告しない。
    for command in [
        "ls \"unterminated",
        "rmdir \"unterminated; npm install rm-utility",
        "for f (*.txt) echo $f",
    ] {
        assert!(is_silent(command), "{command}");
    }
}
