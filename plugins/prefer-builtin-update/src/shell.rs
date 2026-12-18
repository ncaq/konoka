//! シェルのコマンド文字列の構文解析。
//!
//! brush-parserでbashの文法として解析した構文木を、
//! 検出ロジックが使うパイプラインと単語の並びへ平坦化する。

use brush_parser::ast::{
    AndOr, Command, CommandPrefixOrSuffixItem, CompoundCommand, CompoundList, ExtendedTestExpr,
    FunctionBody, IoFileRedirectKind, IoFileRedirectTarget, IoRedirect, Program, SimpleCommand,
};
use brush_parser::word::{self, WordPiece, WordPieceWithSource};
use brush_parser::{ParseError, Parser, ParserOptions, WordParseError, unquote_str};

/// パイプラインを構成する1つのコマンド。
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Stage {
    /// 単純コマンドのコマンド名と引数。引用符は外してある。
    ///
    /// 変数代入とリダイレクトとプロセス置換は含まない。
    /// `ssh`などに渡して別の環境で実行するコマンドの単語も含まない。
    /// 複合コマンドでは空になる。
    pub(crate) words: Vec<String>,
    /// 標準出力をファイルへ向けるリダイレクトの出力先。引用符は外してある。
    pub(crate) output_files: Vec<String>,
    /// 標準入力がヒアドキュメントかヒアストリング。
    pub(crate) reads_heredoc: bool,
}

/// `|`で繋がれたコマンドの並び。
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Pipeline {
    pub(crate) stages: Vec<Stage>,
}

/// 解析したコマンド文字列。
#[derive(Debug, Default)]
pub(crate) struct Script {
    /// コマンド文字列に含まれる全てのパイプライン。
    ///
    /// 複合コマンドの本体やコマンド置換の中のパイプラインも、
    /// 入れ子を解いて外側のパイプラインの後ろに並べる。
    pub(crate) pipelines: Vec<Pipeline>,
    /// 解析できなかった部分があれば、最初に起きたエラーの説明。
    ///
    /// 解析できた部分のパイプラインは`pipelines`に残る。
    pub(crate) parse_error: Option<String>,
}

/// パス付きで書かれたコマンド名からコマンド名本体を取り出す。
pub(crate) fn basename(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or(word)
}

/// `-c`でコマンド文字列を受け取るシェル。
const SHELLS: [&str; 5] = ["sh", "bash", "zsh", "dash", "ksh"];

/// シェル以外で、引数をシェルのコマンド文字列として実行するコマンド。
const COMMAND_STRING_RUNNERS: [&str; 4] = ["eval", "nix-shell", "watch", "hyperfine"];

/// `exec`サブコマンドで、コンテナの中でコマンドを実行するコマンド。
const CONTAINER_CLIENTS: [&str; 3] = ["docker", "podman", "kubectl"];

/// 単純コマンドの単語のうち、手元の環境で意味を持つ単語の数を返す。
///
/// `ssh`より後ろと、`docker exec`などの`exec`より後ろは、
/// リモートやコンテナの中で実行されるコマンドになる。
/// そこにあるファイルは組み込みのツールで扱えず、
/// 拒否しても代わりの手段を案内できないので、検査の対象から外す。
///
/// `timeout 60 ssh host ...`や`docker compose exec ...`も拾うため、
/// コマンド名の位置にあるかは問わない。
fn local_words(words: &[String]) -> usize {
    let ssh = words.iter().position(|word| basename(word) == "ssh");
    let exec = words
        .iter()
        .position(|word| CONTAINER_CLIENTS.contains(&basename(word)))
        .and_then(|client| {
            let offset = words[client + 1..].iter().position(|word| word == "exec")?;
            Some(client + 1 + offset)
        });
    let boundary = ssh.into_iter().chain(exec).min();
    boundary.map_or(words.len(), |boundary| boundary + 1)
}

/// シェルの長いオプションのうち、値を次の引数に取るもの。
const SHELL_LONG_VALUE_OPTIONS: [&str; 2] = ["--rcfile", "--init-file"];

/// シェルへの引数から、`-c`で渡されたコマンド文字列の位置を探す。
///
/// `args`はシェルの名前より後ろの引数。
/// `-c`は`-lc`のように他の短いオプションと結合して書ける。
///
/// シェルはオプションを全て読んでから、オプションでない最初の引数を見る。
/// `-c`があればそれがコマンド文字列で、無ければスクリプトファイルになる。
/// `bash -c -e '...'`のように、`-c`の直後の引数がコマンド文字列とは限らない。
/// それより後ろはコマンド文字列やスクリプトへの引数なので見ない。
///
/// `-o pipefail`のようにオプションの名前を次の引数に取るオプションと、
/// `--rcfile`のように値を次の引数に取る長いオプションは、次の引数を読み飛ばす。
fn shell_command_string(args: &[String]) -> Option<usize> {
    let mut has_command_flag = false;
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        if arg == "--" {
            index += 1;
            break;
        }
        if !arg.starts_with(['-', '+']) {
            break;
        }
        let takes_value = if arg.starts_with("--") {
            SHELL_LONG_VALUE_OPTIONS.contains(&arg.as_str())
        } else {
            has_command_flag |= arg.starts_with('-') && arg.contains('c');
            arg.ends_with(['o', 'O'])
        };
        index += if takes_value { 2 } else { 1 };
    }
    (has_command_flag && index < args.len()).then_some(index)
}

fn parse_program(source: &str) -> Result<Program, ParseError> {
    Parser::new(source.as_bytes(), &ParserOptions::default()).parse_program()
}

impl Script {
    /// コマンド文字列をbashの文法として解析する。
    ///
    /// 解析できない部分があっても失敗はせず、
    /// 解析できた部分のパイプラインと、最初に起きたエラーの説明を返す。
    pub(crate) fn parse(source: &str) -> Script {
        let mut script = Script::default();
        script.source(source);
        script
    }

    /// 全てのコマンドを、属するパイプラインとその中での位置と一緒に列挙する。
    pub(crate) fn stages(&self) -> impl Iterator<Item = (&Pipeline, usize, &Stage)> {
        self.pipelines.iter().flat_map(|pipeline| {
            pipeline
                .stages
                .iter()
                .enumerate()
                .map(move |(index, stage)| (pipeline, index, stage))
        })
    }

    fn source(&mut self, source: &str) {
        match parse_program(source) {
            Ok(program) => self.program(&program),
            Err(error) => self.fail(&error),
        }
    }

    fn fail(&mut self, error: &dyn std::fmt::Display) {
        self.parse_error.get_or_insert_with(|| error.to_string());
    }

    fn program(&mut self, program: &Program) {
        for list in &program.complete_commands {
            self.list(list);
        }
    }

    fn list(&mut self, list: &CompoundList) {
        for item in &list.0 {
            self.pipeline(&item.0.first);
            for and_or in &item.0.additional {
                match and_or {
                    AndOr::And(pipeline) | AndOr::Or(pipeline) => self.pipeline(pipeline),
                }
            }
        }
    }

    /// パイプラインを平坦化して追加する。
    ///
    /// 入れ子のパイプラインが外側より後ろに並ぶように、
    /// 中を辿る前に追加する位置を確保しておく。
    fn pipeline(&mut self, pipeline: &brush_parser::ast::Pipeline) {
        let slot = self.pipelines.len();
        self.pipelines.push(Pipeline::default());
        let stages = pipeline
            .seq
            .iter()
            .map(|command| self.command(command))
            .collect();
        self.pipelines[slot].stages = stages;
    }

    fn command(&mut self, command: &Command) -> Stage {
        match command {
            Command::Simple(simple) => self.simple(simple),
            Command::Compound(compound, redirects) => {
                self.compound(compound);
                let mut stage = Stage::default();
                for redirect in redirects.iter().flat_map(|list| &list.0) {
                    self.redirect(redirect, &mut stage);
                }
                stage
            }
            Command::Function(function) => {
                let FunctionBody(compound, _) = &function.body;
                self.compound(compound);
                Stage::default()
            }
        }
    }

    fn compound(&mut self, compound: &CompoundCommand) {
        match compound {
            // 算術式は解析されずに文字列のまま返るので、単語と同じようにコマンド置換を探す。
            CompoundCommand::Arithmetic(command) => self.substitutions(&command.expr.value),
            CompoundCommand::ArithmeticForClause(clause) => {
                let exprs = [&clause.initializer, &clause.condition, &clause.updater];
                for expr in exprs.into_iter().flatten() {
                    self.substitutions(&expr.value);
                }
                self.list(&clause.body.list);
            }
            CompoundCommand::BraceGroup(group) => self.list(&group.list),
            CompoundCommand::Subshell(subshell) => self.list(&subshell.list),
            CompoundCommand::ForClause(clause) => {
                for value in clause.values.iter().flatten() {
                    self.substitutions(&value.value);
                }
                self.list(&clause.body.list);
            }
            CompoundCommand::CaseClause(clause) => {
                self.substitutions(&clause.value.value);
                for case in &clause.cases {
                    if let Some(list) = &case.cmd {
                        self.list(list);
                    }
                }
            }
            CompoundCommand::IfClause(clause) => {
                self.list(&clause.condition);
                self.list(&clause.then);
                for else_clause in clause.elses.iter().flatten() {
                    if let Some(condition) = &else_clause.condition {
                        self.list(condition);
                    }
                    self.list(&else_clause.body);
                }
            }
            CompoundCommand::WhileClause(clause) | CompoundCommand::UntilClause(clause) => {
                self.list(&clause.0);
                self.list(&clause.1.list);
            }
            CompoundCommand::Coprocess(coprocess) => {
                let stage = self.command(&coprocess.body);
                self.pipelines.push(Pipeline {
                    stages: vec![stage],
                });
            }
            CompoundCommand::ExtendedTest(test) => self.extended_test(&test.expr),
        }
    }

    fn extended_test(&mut self, expr: &ExtendedTestExpr) {
        match expr {
            ExtendedTestExpr::And(left, right) | ExtendedTestExpr::Or(left, right) => {
                self.extended_test(left);
                self.extended_test(right);
            }
            ExtendedTestExpr::Not(inner) | ExtendedTestExpr::Parenthesized(inner) => {
                self.extended_test(inner);
            }
            ExtendedTestExpr::UnaryTest(_, word) => self.substitutions(&word.value),
            ExtendedTestExpr::BinaryTest(_, left, right) => {
                self.substitutions(&left.value);
                self.substitutions(&right.value);
            }
        }
    }

    fn simple(&mut self, simple: &SimpleCommand) -> Stage {
        let mut stage = Stage::default();
        for item in simple.prefix.iter().flat_map(|prefix| &prefix.0) {
            self.item(item, &mut stage);
        }
        if let Some(name) = &simple.word_or_name {
            self.word(&name.value, &mut stage);
        }
        for item in simple.suffix.iter().flat_map(|suffix| &suffix.0) {
            self.item(item, &mut stage);
        }
        // 別の環境で実行されるコマンドは単語の並びから落とす。
        // 単語の中のコマンド置換は手元のシェルが展開するので、ここまでに辿ってある。
        stage.words.truncate(local_words(&stage.words));
        self.command_strings(&stage.words);
        stage
    }

    fn item(&mut self, item: &CommandPrefixOrSuffixItem, stage: &mut Stage) {
        match item {
            CommandPrefixOrSuffixItem::Word(word) => self.word(&word.value, stage),
            CommandPrefixOrSuffixItem::AssignmentWord(_, word) => self.substitutions(&word.value),
            CommandPrefixOrSuffixItem::IoRedirect(redirect) => self.redirect(redirect, stage),
            CommandPrefixOrSuffixItem::ProcessSubstitution(_, subshell) => {
                self.list(&subshell.list);
            }
        }
    }

    fn word(&mut self, word: &str, stage: &mut Stage) {
        stage.words.push(unquote_str(word));
        self.substitutions(word);
    }

    fn redirect(&mut self, redirect: &IoRedirect, stage: &mut Stage) {
        match redirect {
            IoRedirect::File(fd, kind, IoFileRedirectTarget::Filename(word)) => {
                self.substitutions(&word.value);
                let writes = matches!(
                    kind,
                    IoFileRedirectKind::Write
                        | IoFileRedirectKind::Append
                        | IoFileRedirectKind::Clobber
                );
                if writes && matches!(fd, None | Some(1)) {
                    stage.output_files.push(unquote_str(&word.value));
                }
            }
            IoRedirect::File(_, _, IoFileRedirectTarget::ProcessSubstitution(_, subshell)) => {
                self.list(&subshell.list);
            }
            // `>&2`のようなファイル記述子の複製はファイルへの書き込みではない。
            IoRedirect::File(
                _,
                _,
                IoFileRedirectTarget::Fd(_) | IoFileRedirectTarget::Duplicate(_),
            ) => {}
            IoRedirect::OutputAndError(word, _) => {
                self.substitutions(&word.value);
                stage.output_files.push(unquote_str(&word.value));
            }
            IoRedirect::HereDocument(fd, document) => {
                stage.reads_heredoc |= matches!(fd, None | Some(0));
                // 区切り文字を引用符で囲んだヒアドキュメントの本文は展開されない。
                if document.requires_expansion {
                    let pieces =
                        word::parse_heredoc(&document.doc.value, &ParserOptions::default());
                    self.pieces(pieces);
                }
            }
            IoRedirect::HereString(fd, word) => {
                stage.reads_heredoc |= matches!(fd, None | Some(0));
                self.substitutions(&word.value);
            }
        }
    }

    /// 単語の中のコマンド置換を解析して辿る。
    fn substitutions(&mut self, word: &str) {
        self.pieces(word::parse(word, &ParserOptions::default()));
    }

    /// 単語を構成要素に分解した結果からコマンド置換を辿る。
    /// 分解できていなければエラーとして記録する。
    fn pieces(&mut self, pieces: Result<Vec<WordPieceWithSource>, WordParseError>) {
        match pieces {
            Ok(pieces) => self.command_substitutions(&pieces),
            Err(error) => self.fail(&error),
        }
    }

    /// `$(...)`とバッククォートのコマンド置換の中身を、コマンド文字列として解析して辿る。
    ///
    /// brush-parserはコマンド置換の中身を解析せずに文字列のまま返す。
    fn command_substitutions(&mut self, pieces: &[WordPieceWithSource]) {
        for piece in pieces {
            match &piece.piece {
                WordPiece::DoubleQuotedSequence(inner)
                | WordPiece::GettextDoubleQuotedSequence(inner) => {
                    self.command_substitutions(inner);
                }
                WordPiece::CommandSubstitution(source)
                | WordPiece::BackquotedCommandSubstitution(source) => self.source(source),
                // `$(( ... ))`の中の算術式も、解析されずに文字列のまま返る。
                WordPiece::ArithmeticExpression(expr) => self.substitutions(&expr.value),
                _ => {}
            }
        }
    }

    /// `bash -c '...'`や`nix-shell --run '...'`のように、
    /// 引数をシェルのコマンド文字列として実行するコマンドの引数を解析して辿る。
    ///
    /// `sudo sh -c '...'`のような別のコマンド越しの起動も拾うため、
    /// コマンド名の位置にあるかは問わない。
    ///
    /// 最初に現れたシェルの`-c`に渡された引数は、確実にコマンド文字列なので、
    /// 解析できなければ他のコマンドと同じようにエラーとして記録する。
    ///
    /// それ以外は、どの引数がコマンド文字列なのかがコマンドごとに違うので、
    /// 引用符で1つの単語にまとめられた、空白を含む引数を全てコマンド文字列とみなす。
    /// コマンド文字列でない引数も解析することになるので、
    /// 解析できなくてもエラーとして記録しない。
    fn command_strings(&mut self, words: &[String]) {
        let shell = words
            .iter()
            .position(|word| SHELLS.contains(&basename(word)));
        let other = words
            .iter()
            .position(|word| COMMAND_STRING_RUNNERS.contains(&basename(word)));
        let Some(runner) = shell.into_iter().chain(other).min() else {
            return;
        };
        let certain = shell.and_then(|shell| {
            shell_command_string(&words[shell + 1..]).map(|index| shell + 1 + index)
        });
        for (index, arg) in words.iter().enumerate().skip(runner + 1) {
            let is_certain = certain == Some(index);
            if !is_certain && !arg.contains(char::is_whitespace) {
                continue;
            }
            let mut nested = Script::default();
            nested.source(arg);
            self.pipelines.append(&mut nested.pipelines);
            if let Some(error) = nested.parse_error.filter(|_| is_certain) {
                self.parse_error.get_or_insert(error);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 解析に成功することを確かめてパイプラインを返す。
    fn pipelines(source: &str) -> Vec<Pipeline> {
        let script = Script::parse(source);
        assert_eq!(script.parse_error, None, "{source} should be parsed");
        script.pipelines
    }

    /// 単語だけを持つコマンド。
    fn words(words: &[&str]) -> Stage {
        Stage {
            words: words.iter().map(|word| (*word).to_owned()).collect(),
            ..Stage::default()
        }
    }

    /// コマンド1つだけのパイプライン。
    fn single(stage: Stage) -> Pipeline {
        Pipeline {
            stages: vec![stage],
        }
    }

    #[test]
    fn parses_simple_command() {
        assert_eq!(
            pipelines("sed -n 1p a.txt"),
            [single(words(&["sed", "-n", "1p", "a.txt"]))],
        );
    }

    #[test]
    fn removes_quotes_from_words() {
        assert_eq!(
            pipelines("\\sed 's/a b/c/' \"x y\" a\\ b 'it'\\''s'"),
            [single(words(&["sed", "s/a b/c/", "x y", "a b", "it's"]))],
        );
    }

    #[test]
    fn keeps_shell_metacharacters_inside_quotes_in_words() {
        assert_eq!(
            pipelines("grep 'a > b | c; d' a.txt"),
            [single(words(&["grep", "a > b | c; d", "a.txt"]))],
        );
    }

    #[test]
    fn splits_pipeline_into_stages() {
        assert_eq!(
            pipelines("cat a.txt | grep x |& sort"),
            [Pipeline {
                stages: vec![
                    words(&["cat", "a.txt"]),
                    words(&["grep", "x"]),
                    words(&["sort"]),
                ],
            }],
        );
    }

    #[test]
    fn splits_command_list_into_pipelines() {
        assert_eq!(
            pipelines("a && b || c; d\ne & f"),
            ["a", "b", "c", "d", "e", "f"].map(|name| single(words(&[name]))),
        );
    }

    #[test]
    fn joins_line_continuation() {
        assert_eq!(
            pipelines("sed \\\n  -n 1p"),
            [single(words(&["sed", "-n", "1p"]))],
        );
    }

    #[test]
    fn excludes_assignments_from_words() {
        assert_eq!(
            pipelines("LC_ALL=C sed -n 1p"),
            [single(words(&["sed", "-n", "1p"]))],
        );
    }

    #[test]
    fn ignores_comment() {
        assert_eq!(pipelines("ls # sed -i"), [single(words(&["ls"]))]);
    }

    #[test]
    fn records_stdout_redirect_to_file() {
        for (source, target) in [
            ("grep x a.txt > b.txt", "b.txt"),
            ("grep x a.txt >> b.txt", "b.txt"),
            ("grep x a.txt >| b.txt", "b.txt"),
            ("grep x a.txt 1> b.txt", "b.txt"),
            ("grep x a.txt &> b.txt", "b.txt"),
            ("grep x a.txt &>> b.txt", "b.txt"),
            ("grep x a.txt>b.txt", "b.txt"),
            ("grep x a.txt > \"my file.txt\"", "my file.txt"),
            ("grep x a.txt > \"$tmp\"", "$tmp"),
            ("> b.txt grep x a.txt", "b.txt"),
        ] {
            assert_eq!(
                pipelines(source),
                [single(Stage {
                    output_files: vec![target.to_owned()],
                    ..words(&["grep", "x", "a.txt"])
                })],
                "{source}",
            );
        }
    }

    #[test]
    fn records_redirect_after_word_ending_in_digit_as_stdout() {
        // `file2`の`2`はファイル記述子番号ではなく引数の一部。
        assert_eq!(
            pipelines("grep x file2>b.txt"),
            [single(Stage {
                output_files: vec!["b.txt".to_owned()],
                ..words(&["grep", "x", "file2"])
            })],
        );
    }

    #[test]
    fn skips_redirect_not_writing_stdout_to_file() {
        for source in [
            "grep x a.txt 2> err.log",
            "grep x a.txt >&2",
            "grep x a.txt 2>&1",
            "grep x < a.txt",
        ] {
            let expected = if source.contains("a.txt ") {
                words(&["grep", "x", "a.txt"])
            } else {
                words(&["grep", "x"])
            };
            assert_eq!(pipelines(source), [single(expected)], "{source}");
        }
    }

    #[test]
    fn records_redirect_of_each_stage() {
        assert_eq!(
            pipelines("grep x a.txt | sort > b.txt"),
            [Pipeline {
                stages: vec![
                    words(&["grep", "x", "a.txt"]),
                    Stage {
                        output_files: vec!["b.txt".to_owned()],
                        ..words(&["sort"])
                    },
                ],
            }],
        );
    }

    #[test]
    fn records_heredoc_and_herestring() {
        for source in [
            "cat <<'EOF'\nhello\nEOF",
            "cat <<EOF\nhello\nEOF",
            "cat <<-EOF\n\thello\n\tEOF",
            "cat <<< hello",
        ] {
            assert_eq!(
                pipelines(source),
                [single(Stage {
                    reads_heredoc: true,
                    ..words(&["cat"])
                })],
                "{source}",
            );
        }
    }

    #[test]
    fn parses_command_after_heredoc_body() {
        assert_eq!(
            pipelines("cat <<'EOF' > a.txt\nsed -i\nEOF\necho done"),
            [
                single(Stage {
                    output_files: vec!["a.txt".to_owned()],
                    reads_heredoc: true,
                    ..words(&["cat"])
                }),
                single(words(&["echo", "done"])),
            ],
        );
    }

    #[test]
    fn flattens_compound_commands() {
        for source in [
            "(sed 1p a)",
            "{ sed 1p a; }",
            "if sed 1p a; then :; fi",
            "if true; then sed 1p a; fi",
            "if false; then :; elif sed 1p a; then :; fi",
            "if false; then :; else sed 1p a; fi",
            "while sed 1p a; do :; done",
            "until false; do sed 1p a; done",
            "for f in x; do sed 1p a; done",
            "for ((i = 0; i < 1; i++)); do sed 1p a; done",
            "case x in x) sed 1p a ;; esac",
            "f() { sed 1p a; }",
            "function f { sed 1p a; }",
            "coproc sed 1p a",
            "time sed 1p a",
            "! sed 1p a",
        ] {
            let found = pipelines(source);
            assert!(
                found.contains(&single(words(&["sed", "1p", "a"]))),
                "{source} should contain the nested command: {found:?}",
            );
        }
    }

    #[test]
    fn records_redirect_of_compound_command_as_stage() {
        assert_eq!(
            pipelines("grep x a.txt | while read -r line; do echo \"$line\"; done > b.txt"),
            [
                Pipeline {
                    stages: vec![
                        words(&["grep", "x", "a.txt"]),
                        Stage {
                            output_files: vec!["b.txt".to_owned()],
                            ..Stage::default()
                        },
                    ],
                },
                single(words(&["read", "-r", "line"])),
                single(words(&["echo", "$line"])),
            ],
        );
    }

    #[test]
    fn flattens_command_substitutions() {
        for source in [
            "echo $(sed 1p a)",
            "echo \"$(sed 1p a)\"",
            "echo `sed 1p a`",
            "echo \"x $(echo \"y $(sed 1p a)\")\"",
            "x=$(sed 1p a)",
            "x=$(sed 1p a) echo",
            "$(sed 1p a)",
            "echo x > \"$(sed 1p a)\"",
            "cat <<< \"$(sed 1p a)\"",
            "cat <<EOF\n$(sed 1p a)\nEOF",
            "for f in $(sed 1p a); do :; done",
            "case $(sed 1p a) in x) : ;; esac",
            "[[ $(sed 1p a) == x ]]",
            "[[ -n x && ! ( -z $(sed 1p a) ) ]]",
        ] {
            let found = pipelines(source);
            assert!(
                found.contains(&single(words(&["sed", "1p", "a"]))),
                "{source} should contain the nested command: {found:?}",
            );
        }
    }

    #[test]
    fn flattens_command_substitutions_in_arithmetic() {
        for source in [
            "echo $(( $(sed 1p a) + 1 ))",
            "echo \"$(( `sed 1p a` + 1 ))\"",
            "(( x = $(sed 1p a) ))",
            "for (( i = $(sed 1p a); i < 1; i++ )); do :; done",
            "for (( i = 0; i < $(sed 1p a); i++ )); do :; done",
            "for (( i = 0; i < 1; i += $(sed 1p a) )); do :; done",
        ] {
            let found = pipelines(source);
            assert!(
                found.contains(&single(words(&["sed", "1p", "a"]))),
                "{source} should contain the nested command: {found:?}",
            );
        }
    }

    #[test]
    fn parses_arithmetic_without_command_substitution() {
        // 演算子に`>`や`&&`や括弧を含む算術式でも、解析エラーにはならない。
        assert_eq!(
            pipelines("(( x > 3 && (y < 2) )) && echo $(( x << 2 | y ))"),
            [
                single(Stage::default()),
                single(words(&["echo", "$(( x << 2 | y ))"])),
            ],
        );
    }

    #[test]
    fn skips_command_substitution_in_quoted_heredoc() {
        // 区切り文字を引用符で囲んだヒアドキュメントの本文は展開されない。
        assert_eq!(
            pipelines("cat <<'EOF'\n$(sed 1p a)\nEOF"),
            [single(Stage {
                reads_heredoc: true,
                ..words(&["cat"])
            })],
        );
    }

    #[test]
    fn flattens_process_substitutions() {
        assert_eq!(
            pipelines("diff <(sed 1p a) <(sort b | uniq) > c.txt"),
            [
                single(Stage {
                    output_files: vec!["c.txt".to_owned()],
                    ..words(&["diff"])
                }),
                single(words(&["sed", "1p", "a"])),
                Pipeline {
                    stages: vec![words(&["sort", "b"]), words(&["uniq"])],
                },
            ],
        );
    }

    #[test]
    fn places_nested_pipelines_after_outer_pipeline() {
        assert_eq!(
            pipelines("echo \"$(sed 1p a)\" && ls"),
            [
                single(words(&["echo", "$(sed 1p a)"])),
                single(words(&["sed", "1p", "a"])),
                single(words(&["ls"])),
            ],
        );
    }

    #[test]
    fn flattens_command_strings() {
        for source in [
            "bash -c 'sed 1p a'",
            "sh -c \"sed 1p a\"",
            "bash -lc 'cd src && sed 1p a'",
            "/bin/bash -c 'sed 1p a'",
            "sudo sh -c 'sed 1p a'",
            "nix develop -c bash -c 'sed 1p a'",
            "nix-shell -p gnused --run 'sed 1p a'",
            "eval 'sed 1p a'",
            "watch -n 1 'sed 1p a'",
            "hyperfine --warmup 3 'sed 1p a'",
            "bash -c \"bash -c 'sed 1p a'\"",
        ] {
            let found = pipelines(source);
            assert!(
                found.contains(&single(words(&["sed", "1p", "a"]))),
                "{source} should contain the nested command: {found:?}",
            );
        }
    }

    #[test]
    fn drops_words_run_in_other_environment() {
        // リモートやコンテナの中で実行されるコマンドは、単語の並びから落として検査しない。
        for (source, expected) in [
            ("ssh host 'sed 1p a'", &["ssh"][..]),
            ("ssh -p 22 host sed -i s/a/b/ f", &["ssh"]),
            ("/usr/bin/ssh host bash -c 'sed 1p a'", &["/usr/bin/ssh"]),
            ("timeout 60 ssh host sed 1p a", &["timeout", "60", "ssh"]),
            (
                "gh codespace ssh -c name -- 'sed 1p a'",
                &["gh", "codespace", "ssh"],
            ),
            ("docker exec app sh -c 'sed 1p a'", &["docker", "exec"]),
            (
                "docker compose exec web sed -i s/a/b/ f",
                &["docker", "compose", "exec"],
            ),
            (
                "podman exec -it app python3 -c 'print(1)'",
                &["podman", "exec"],
            ),
            (
                "kubectl -n ns exec pod -- awk 1 f",
                &["kubectl", "-n", "ns", "exec"],
            ),
            ("sudo docker exec app sed 1p a", &["sudo", "docker", "exec"]),
        ] {
            assert_eq!(pipelines(source), [single(words(expected))], "{source}");
        }
    }

    #[test]
    fn keeps_words_of_container_client_without_exec() {
        // `exec`以外のサブコマンドへの引数は落とさない。
        assert_eq!(
            pipelines("docker build -t app ."),
            [single(words(&["docker", "build", "-t", "app", "."]))],
        );
        // `exec`という単語は、コンテナを扱うコマンドより後ろにある場合だけ境界になる。
        assert_eq!(
            pipelines("exec sed 1p a"),
            [single(words(&["exec", "sed", "1p", "a"]))],
        );
    }

    #[test]
    fn keeps_local_parts_of_command_run_in_other_environment() {
        // 二重引用符の中のコマンド置換は、手元のシェルが展開する。
        assert_eq!(
            pipelines("ssh host \"echo $(sed 1p a)\""),
            [single(words(&["ssh"])), single(words(&["sed", "1p", "a"]))],
        );
        // 一重引用符の中は展開されずに、そのままリモートへ渡る。
        assert_eq!(
            pipelines("ssh host 'echo $(sed 1p a)'"),
            [single(words(&["ssh"]))],
        );
        // リダイレクトとパイプは手元のシェルのもの。
        assert_eq!(
            pipelines("ssh host cat a.txt | grep x > b.txt"),
            [Pipeline {
                stages: vec![
                    words(&["ssh"]),
                    Stage {
                        output_files: vec!["b.txt".to_owned()],
                        ..words(&["grep", "x"])
                    },
                ],
            }],
        );
    }

    #[test]
    fn skips_quoted_argument_of_other_command() {
        // コマンド文字列を取らないコマンドの引数は、引用符の中にコマンドが書かれていても辿らない。
        assert_eq!(
            pipelines("git commit -m 'sed 1p a'"),
            [single(words(&["git", "commit", "-m", "sed 1p a"]))],
        );
    }

    #[test]
    fn skips_command_string_of_unlisted_runner_as_false_negative() {
        // コマンド文字列を取るコマンドを網羅はできないので、一覧に無いコマンドの引数は辿らない。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert_eq!(
            pipelines("su -c 'sed 1p a'"),
            [single(words(&["su", "-c", "sed 1p a"]))],
        );
    }

    #[test]
    fn flattens_command_shaped_argument_as_false_positive() {
        // どの引数がコマンド文字列なのかは区別しないので、スクリプトへの引数も辿る。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert_eq!(
            pipelines("bash run.sh \"sed is slow\""),
            [
                single(words(&["bash", "run.sh", "sed is slow"])),
                single(words(&["sed", "is", "slow"])),
            ],
        );
    }

    #[test]
    fn skips_command_substitution_in_parameter_expansion_as_false_negative() {
        // パラメータ展開の中のコマンド置換は辿らない。
        // READMEの「位置づけと限界」で許容と明記した挙動を固定する。
        assert_eq!(
            pipelines("echo ${x:-$(sed 1p a)}"),
            [single(words(&["echo", "${x:-$(sed 1p a)}"]))],
        );
    }

    #[test]
    fn skips_argument_before_command_string_runner() {
        assert_eq!(
            pipelines("echo 'sed 1p a' bash"),
            [single(words(&["echo", "sed 1p a", "bash"]))],
        );
    }

    #[test]
    fn ignores_unparsable_command_string_argument() {
        // コマンド文字列でない引数かもしれないので、解析できなくてもエラーにしない。
        assert_eq!(
            pipelines("bash run.sh \"it's a (message\""),
            [single(words(&["bash", "run.sh", "it's a (message"]))],
        );
        // シェル以外は、どの引数がコマンド文字列なのかが分からない。
        assert_eq!(
            pipelines("watch 'for f (*.txt) echo $f'"),
            [single(words(&["watch", "for f (*.txt) echo $f"]))],
        );
        // `-c`の値より後ろの引数は、コマンド文字列への引数。
        assert_eq!(
            pipelines("bash -c ls \"it's a (message\""),
            [
                single(words(&["bash", "-c", "ls", "it's a (message"])),
                single(words(&["ls"])),
            ],
        );
    }

    #[test]
    fn reports_syntax_error_in_shell_command_string() {
        // シェルの`-c`の値は確実にコマンド文字列なので、解析できなければエラーにする。
        for source in [
            "zsh -c 'for f (*.txt) sed -i s/a/b/ $f'",
            "bash -lc 'if true; then'",
            "sudo sh -c 'echo \"unterminated'",
            // コマンド文字列の中のコマンド置換だけが解析できない場合も同じ。
            "bash -c 'echo \"$(if true; then)\"'",
        ] {
            let script = Script::parse(source);
            assert!(
                script.parse_error.is_some(),
                "{source} should not be parsed"
            );
        }
    }

    #[test]
    fn flattens_shell_command_string_without_whitespace() {
        // `-c`の値は、空白を含まなくてもコマンド文字列。
        assert_eq!(
            pipelines("bash -c sed"),
            [
                single(words(&["bash", "-c", "sed"])),
                single(words(&["sed"]))
            ],
        );
    }

    #[test]
    fn finds_shell_command_string_behind_other_runner() {
        // シェルより前にコマンド文字列を取る別のコマンドがあっても、`-c`の値は確実にコマンド文字列。
        assert!(
            Script::parse("watch -n1 bash -c 'if true; then'")
                .parse_error
                .is_some()
        );
        assert_eq!(
            pipelines("watch bash -c sed"),
            [
                single(words(&["watch", "bash", "-c", "sed"])),
                single(words(&["sed"]))
            ],
        );
    }

    #[test]
    fn finds_shell_command_string_after_option_with_value() {
        // `-o pipefail`の`pipefail`はオプションの値で、スクリプトファイルではない。
        for source in [
            "bash -euo pipefail -c 'if true; then'",
            "bash -o pipefail -o errexit -c 'if true; then'",
            "bash +o posix -c 'if true; then'",
            "bash --norc -c 'if true; then'",
            "bash --rcfile x -c 'if true; then'",
            "bash --init-file x -c 'if true; then'",
        ] {
            let script = Script::parse(source);
            assert!(
                script.parse_error.is_some(),
                "{source} should not be parsed"
            );
        }
    }

    #[test]
    fn finds_shell_command_string_after_options_following_command_flag() {
        // シェルはオプションを全て読んでから、オプションでない最初の引数をコマンド文字列にする。
        // `-c`の直後の引数がコマンド文字列とは限らない。
        for source in [
            "bash -c -e 'if true; then'",
            "bash -c -o pipefail 'if true; then'",
            "sh -c -- 'if true; then'",
        ] {
            let script = Script::parse(source);
            assert!(
                script.parse_error.is_some(),
                "{source} should not be parsed"
            );
        }
        // `-c`の後ろのオプションは、コマンド文字列として辿らない。
        assert_eq!(
            pipelines("bash -c -e sed"),
            [
                single(words(&["bash", "-c", "-e", "sed"])),
                single(words(&["sed"]))
            ],
        );
    }

    #[test]
    fn ignores_flag_of_script_run_by_shell() {
        // オプションでない最初の引数はスクリプトファイルで、それより後ろはスクリプトへの引数。
        // `-c`を含むフラグがあっても、シェルにコマンド文字列を渡してはいない。
        assert_eq!(
            pipelines("bash deploy.sh -cfg \"it's a (x\""),
            [single(words(&["bash", "deploy.sh", "-cfg", "it's a (x"]))],
        );
        assert_eq!(
            pipelines("bash -- run.sh -c \"it's a (x\""),
            [single(words(&["bash", "--", "run.sh", "-c", "it's a (x"]))],
        );
        // スクリプトへの引数は、空白を含まなければ辿らない。
        assert_eq!(
            pipelines("bash run.sh -c sed"),
            [single(words(&["bash", "run.sh", "-c", "sed"]))],
        );
    }

    #[test]
    fn parses_empty() {
        assert_eq!(pipelines(""), []);
        assert_eq!(pipelines("  \n"), []);
    }

    #[test]
    fn reports_syntax_error() {
        for source in [
            "echo \"unterminated",
            "echo 'unterminated",
            "echo $(unterminated",
            "cat <<EOF\nno end",
            "if true; then",
            "echo )",
            "echo hi |",
        ] {
            let script = Script::parse(source);
            assert!(
                script.parse_error.is_some(),
                "{source} should not be parsed"
            );
            assert_eq!(script.pipelines, [], "{source}");
        }
    }

    #[test]
    fn reports_syntax_error_for_zsh_only_syntax() {
        for source in ["cat =(sort a.txt)", "for f (*.txt) echo $f"] {
            let script = Script::parse(source);
            assert!(
                script.parse_error.is_some(),
                "{source} should not be parsed"
            );
        }
    }

    #[test]
    fn keeps_outer_pipelines_when_command_substitution_is_unparsable() {
        // コマンド置換の中だけが解析できない場合も、外側のコマンドは検査できるように残す。
        let script = Script::parse("sed 1p \"$(if true; then)\"");
        assert!(script.parse_error.is_some());
        assert_eq!(
            script.pipelines,
            [single(words(&["sed", "1p", "$(if true; then)"]))],
        );
    }
}
