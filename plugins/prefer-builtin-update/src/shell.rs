//! シェルのコマンド文字列の構文解析。
//!
//! brush-parserでbashの文法として解析した構文木を、
//! 検出ロジックが使うパイプラインと単語の並びへ平坦化する。

use crate::command::{basename, local_words};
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

/// `-c`でコマンド文字列を受け取るシェル。
const SHELLS: [&str; 5] = ["sh", "bash", "zsh", "dash", "ksh"];

/// シェル以外で、引数をシェルのコマンド文字列として実行するコマンド。
const COMMAND_STRING_RUNNERS: [&str; 4] = ["eval", "nix-shell", "watch", "hyperfine"];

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
