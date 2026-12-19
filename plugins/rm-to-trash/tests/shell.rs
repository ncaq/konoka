//! コマンド文字列をbashの文法として解析して、
//! 実行される`rm`をどこに見つけるかの検証。
//!
//! 見つけた`rm`の扱いは、書き換えの結果から3通りに見分ける。
//!
//! - 位置を特定できた`rm`は、その`rm`だけが`trash`に書き換わる。
//! - 見つけたが位置を特定できなかった`rm`は、書き換えられないので、
//!   前に置いた`rm b; `も含めて何も書き換えない。
//! - 実行されないものとして見つけなかった`rm`は、
//!   前に置いた`rm b; `だけが書き換わる。

mod common;

use common::{is_silent, rewrite, warning, with_only_rm_replaced};

/// ただ1つある`rm`を、位置を特定して実行される`rm`として見つけることを確かめる。
fn assert_located(source: &str) {
    assert_eq!(
        rewrite(source),
        Some(with_only_rm_replaced(source)),
        "{source}"
    );
}

/// 前に置いた`rm`。見つけた`rm`の位置を特定できたかを見分けるために使う。
const PROBE: &str = "rm b; ";

/// `rm`を実行される`rm`として見つけたが、位置を特定できなかったことを確かめる。
fn assert_found_without_location(source: &str) {
    let command = format!("{PROBE}{source}");
    assert_eq!(rewrite(&command), None, "{command}");
    assert_eq!(warning(&command), None, "{command} should be parsed");
}

/// `rm`を実行される`rm`として見つけなかったことを確かめる。
fn assert_not_found(source: &str) {
    let command = format!("{PROBE}{source}");
    assert_eq!(
        rewrite(&command),
        Some(format!("trash b; {source}")),
        "{command}"
    );
}

#[test]
fn parses_simple_command() {
    assert_eq!(rewrite("rm -rf foo").as_deref(), Some("trash -rf foo"));
}

#[test]
fn reads_command_name_as_written_and_arguments_unquoted() {
    // コマンド名は引用符も含めて書かれた通りに見る。
    assert!(rewrite("'rm' \"a b\"").is_none());
    // 引数は引用符を外して見る。
    assert!(rewrite("rm \"-I\" a").is_none());
    assert_eq!(rewrite("rm \"a b\"").as_deref(), Some("trash \"a b\""));
}

#[test]
fn excludes_assignments_and_redirects_from_words() {
    // 変数代入がコマンド名に見えると、`rm`を実行されるコマンドとして見つけられない。
    // リダイレクトの対象が引数に見えると、`-I`を互換性の無いフラグと取り違える。
    assert_eq!(
        rewrite("FOO=bar rm a > -I 2>&1").as_deref(),
        Some("FOO=bar trash a > -I 2>&1"),
    );
}

#[test]
fn flattens_command_lists_and_pipelines() {
    assert_eq!(
        rewrite("rm a && rm b || rm c; rm d | rm e\nrm f & rm g").as_deref(),
        Some("trash a && trash b || trash c; trash d | trash e\ntrash f & trash g"),
    );
}

#[test]
fn flattens_compound_commands() {
    for source in [
        "(rm a)",
        "{ rm a; }",
        "if rm a; then :; fi",
        "if true; then rm a; fi",
        "if false; then :; elif rm a; then :; fi",
        "if false; then :; else rm a; fi",
        "while rm a; do :; done",
        "until false; do rm a; done",
        "for f in x; do rm a; done",
        "for ((i = 0; i < 1; i++)); do rm a; done",
        "case x in x) rm a ;; esac",
        "f() { rm a; }",
        "coproc rm a",
        "time rm a",
        "! rm a",
        "diff <(rm a) b",
        "cat < <(rm a)",
    ] {
        assert_located(source);
    }
}

#[test]
fn locates_word_in_command_substitution() {
    for source in [
        "echo $(rm a)",
        "echo \"x $(rm a) y\"",
        "echo `rm a`",
        "echo \"outer $(echo \"inner $(rm a)\")\"",
        "x=$(rm a)",
        "echo x > \"$(rm a)\"",
        "cat <<< \"$(rm a)\"",
        "for f in $(rm a); do :; done",
        "case $(rm a) in x) : ;; esac",
        "[[ -n $(rm a) ]]",
        "echo 日本語$(rm a)",
        // パラメータ展開と算術式の中。
        "echo ${x:-$(rm a)}",
        "echo \"${x:-$(rm a)}\"",
        "echo ${x:-\"$(rm a)\"}",
        "echo ${x:-${y:-$(rm a)}}",
        "echo ${x/$(rm a)/b}",
        "echo ${x:-`rm a`}",
        "echo $(( $(rm a) + 1 ))",
        "echo \"$(( 1 + $(rm a) ))\"",
        "echo 日本語${x:-$(rm a)}",
        // `case`のパターンと、複製するファイル記述子。
        "case x in $(rm a)) : ;; esac",
        "echo x >&$(rm a)",
    ] {
        assert_located(source);
    }
}

#[test]
fn finds_word_in_arithmetic_command_and_heredoc_body() {
    // 位置を特定できるとは限らないが、実行されるコマンドとして見つける。
    // 見つけていれば、前に置いた`rm`だけを書き換えることはしない。
    for source in [
        "(( $(rm a) ))",
        "for (( i = $(rm a); i < 1; i++ )); do :; done",
        "for (( i = 0; i < $(rm a); i++ )); do :; done",
        "for (( i = 0; i < 1; i += $(rm a) )); do :; done",
        "cat <<EOF\n$(rm a)\nEOF",
        "cat <<EOF\nx `rm a` y\nEOF",
        "cat <<-EOF\n\t$(rm a)\n\tEOF",
    ] {
        let command = format!("{PROBE}{source}");
        let rewritten = rewrite(&command);
        assert_ne!(rewritten, Some(format!("trash b; {source}")), "{command}");
        let fully_rewritten = format!("trash b; {}", with_only_rm_replaced(source));
        assert!(
            rewritten.is_none_or(|rewritten| rewritten == fully_rewritten),
            "{command}",
        );
    }
}

#[test]
fn follows_quoting_rules_inside_parameter_expansion() {
    // パターンを取らない展開では、二重引用符の中の`'`はただの文字なので、
    // 囲まれたコマンド置換も実行される。
    assert_located("echo \"${x:-'$(rm a)'}\"");
    // 二重引用符の外では`'`は引用符なので、中身はただの文字列。
    assert_not_found("echo ${x:-'$(rm a)'}");
}

#[test]
fn treats_single_quote_as_literal_inside_double_quoted_expansion() {
    // 以下はbashで、二重引用符の中でも`'`に囲まれたコマンド置換が実行される書き方。
    for source in [
        "echo \"${x:-'$(rm a)'}\"",
        "echo \"${x:='$(rm a)'}\"",
        "echo \"${x:?'$(rm a)'}\"",
        "echo \"${x:+'$(rm a)'}\"",
        "echo \"${x:'$(rm a)'}\"",
        "echo \"$(( '$(rm a)' ))\"",
    ] {
        assert_located(source);
    }
    // 添字の中の`'`は、見つけても位置を特定できないものとして扱う。
    assert_found_without_location("echo \"${x['$(rm a)']}\"");
}

#[test]
fn treats_single_quote_as_quote_inside_pattern_expansion() {
    // パターンを取る展開は、二重引用符の中でも中身の全体が引用符の外と同じ規則になる。
    // `'`に囲まれたコマンド置換はただの文字列で、実行されない。
    for source in [
        "echo \"${x#'$(rm a)'}\"",
        "echo \"${x##'$(rm a)'}\"",
        "echo \"${x%'$(rm a)'}\"",
        "echo \"${x%%'$(rm a)'}\"",
        "echo \"${x/'$(rm a)'/y}\"",
        "echo \"${x//'$(rm a)'/y}\"",
        "echo \"${x/y/'$(rm a)'}\"",
        "echo \"${x^'$(rm a)'}\"",
        "echo \"${x^^'$(rm a)'}\"",
        "echo \"${x,'$(rm a)'}\"",
        "echo \"${x,,'$(rm a)'}\"",
    ] {
        assert_not_found(source);
    }
    // 引用符に囲まれていないコマンド置換は、パターンの中でも実行される。
    for source in [
        "echo \"${x#$(rm a)}\"",
        "echo \"${x/$(rm a)/y}\"",
        "echo \"${x/y/$(rm a)}\"",
        "echo \"${x^^$(rm a)}\"",
    ] {
        assert_located(source);
    }
}

#[test]
fn reads_subscript_and_substring_as_arithmetic() {
    // 通常の配列の添字と部分文字列の式は、算術式として評価される。
    // 二重引用符の外でも、パターンを取る展開でも、`'`に囲まれたコマンド置換が実行される。
    // 添字の中の`'`は、見つけても位置を特定できないものとして扱う。
    for source in [
        "echo ${x['$(rm a)']}",
        "echo \"${x['$(rm a)']}\"",
        "echo ${x['$(rm a)']#y}",
        "echo \"${x['$(rm a)']#y}\"",
        "echo \"${x['$(rm a)']/y/z}\"",
        "echo ${x['$(rm a)']:-d}",
        "echo ${!x['$(rm a)']}",
        "echo ${#x['$(rm a)']}",
        "echo ${x[${y['$(rm a)']}]}",
    ] {
        assert_found_without_location(source);
    }
    // 部分文字列の式の中は、位置を特定できる。
    for source in [
        "echo ${x:'$(rm a)'}",
        "echo ${x:0:'$(rm a)'}",
        "echo \"${x:0:'$(rm a)'}\"",
    ] {
        assert_located(source);
    }
}

#[test]
fn loses_span_in_subscript_with_single_quote() {
    // 連想配列の添字では`'`は引用符で、囲まれたコマンド置換は実行されない。
    // どちらの配列かは分からないので、`'`を含む添字の中は位置を特定できないものとして扱う。
    for source in [
        "echo ${x['$(rm a)']}",
        "echo \"${x['$(rm a)']#y}\"",
        "echo ${x['k'$(rm a)]}",
    ] {
        assert_found_without_location(source);
    }
}

#[test]
fn locates_word_in_subscript_without_single_quote() {
    // `'`に囲まれていないコマンド置換は、どちらの配列の添字でも実行される。
    for source in [
        "echo ${x[$(rm a)]}",
        "echo \"${x[$(rm a)]}\"",
        "echo \"${x[$(rm a)]#y}\"",
        "echo ${x[\"$(rm a)\"]}",
        "echo ${x[1 + $(rm a)]:-d}",
    ] {
        assert_located(source);
    }
}

#[test]
fn reads_operand_after_subscript_by_its_own_rule() {
    // 添字より後ろは、添字とは別に展開の種類ごとの規則で読む。
    assert_not_found("echo \"${x[0]#'$(rm a)'}\"");
    assert_not_found("echo ${x[0]:-'$(rm a)'}");
    assert_located("echo \"${x[0]:-'$(rm a)'}\"");
    assert_located("echo \"${x['k']#$(rm a)}\"");
}

#[test]
fn loses_span_in_assignment_subscript_with_single_quote() {
    // 通常の配列への代入の添字も算術式として評価されるので、
    // `'`に囲まれたコマンド置換が実行される。
    // `${x[...]}`の添字と同じく、`'`を含む添字の中は位置を特定できないものとして扱う。
    for source in [
        "x['$(rm a)']=1",
        "x['$(rm a)']=1 cmd",
        "x['$(rm a)']+=1",
        "declare x['$(rm a)']=1",
        "readonly x['$(rm a)']=1",
        "local -a x['$(rm a)']=1",
        "export x['$(rm a)']=1",
        "x+=(['$(rm a)']=1)",
        "x=([k]=v ['$(rm a)']=2 plain)",
    ] {
        assert_found_without_location(source);
    }
}

#[test]
fn locates_word_in_assignment_without_single_quoted_subscript() {
    // `'`に囲まれていないコマンド置換は、添字の中でも値の中でも位置を特定できる。
    for source in [
        "x[$(rm a)]=1",
        "x[\"$(rm a)\"]=1",
        "declare x[$(rm a)]=1",
        "x=([$(rm a)]=1)",
        "x=($(rm a) 'b')",
        "x['k']=$(rm a)",
        "x=(['k']=$(rm a))",
    ] {
        assert_located(source);
    }
}

#[test]
fn ignores_parameter_expansion_without_command_substitution() {
    // コマンド置換を含まない展開は、解析エラーにも実行される`rm`にもならない。
    for source in [
        "echo $x $1 $# $? $@ ${x} ${#x} ${x[@]} ${!x} ${x:-rm} ${x%.*} ${x##*/}",
        "echo ${x//a/b} ${x:1:2} ${x^^} ${x@Q} ${x:-\"a b\"} ${x:-'a b'} ${x//\\//_}",
        "echo $((1 + 2)) $((x * (y + 1))) \"$((x))\"",
    ] {
        assert_not_found(source);
    }
}

#[test]
fn loses_span_in_nested_backquotes() {
    // 入れ子のバッククォートはエスケープが外れた形で返るので、位置を特定できない。
    assert_found_without_location("echo `echo \\`rm a\\``");
}

#[test]
fn loses_span_of_word_with_line_continuation() {
    // 行の継続を含む単語は、書かれた通りの文字列と一致しないので、位置を特定できない。
    assert_found_without_location("r\\\nm a");
    // 行の継続を含む単語が引数なら、`rm`の位置は特定できる。
    assert_eq!(rewrite("rm a\\\nb").as_deref(), Some("trash a\\\nb"));
    // 行の継続が単語の間にあるだけなら、位置は特定できる。
    assert_eq!(rewrite("rm a \\\n  b").as_deref(), Some("trash a \\\n  b"));
}

#[test]
fn skips_quoted_text_and_heredoc_body() {
    for source in [
        "echo \"rm a; rm b\" 'rm c'",
        "git commit -m \"rm a; rm b\"",
        "bash -c 'rm a'",
        "cat <<'EOF'\nrm a\nEOF",
        "cat <<EOF\nrm a\nEOF",
        // 終端の語に引用符が付いたヒアドキュメントの本文は展開されない。
        "cat <<'EOF'\n$(rm a)\nEOF",
    ] {
        assert_not_found(source);
    }
    // ヒアドキュメントの本文の後ろは、また別のコマンド。
    assert_eq!(
        rewrite("cat <<'EOF'\nrm a\nEOF\nrm b").as_deref(),
        Some("cat <<'EOF'\nrm a\nEOF\ntrash b"),
    );
}

#[test]
fn ignores_comment() {
    assert_not_found("ls # rm a");
}

#[test]
fn parses_empty() {
    assert!(is_silent(""));
    assert!(is_silent("  \n"));
}

#[test]
fn reports_syntax_error() {
    for source in [
        "rm \"unterminated",
        "rm $(unterminated",
        "if rm a; then",
        // zshは受け付けるが、bashの文法では`{`の後ろに空白が要る。
        "{rm a;}",
        "for f (*.txt) rm $f",
        // コマンド置換の中だけが解析できない場合も同じ。
        "rm \"$(if true; then)\"",
    ] {
        assert!(warning(source).is_some(), "{source} should not be parsed");
    }
}
