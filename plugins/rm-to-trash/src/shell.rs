//! シェルのコマンド文字列の構文解析。
//!
//! brush-parserでbashの文法として解析した構文木から、
//! 単純コマンドの単語の並びを、元のコマンド文字列の中での位置と一緒に取り出す。

use brush_parser::ast::{
    self, AndOr, Assignment, AssignmentName, AssignmentValue, Command, CommandPrefixOrSuffixItem,
    CompoundCommand, CompoundList, ExtendedTestExpr, FunctionBody, IoFileRedirectTarget,
    IoRedirect, Program, SimpleCommand, UnexpandedArithmeticExpr,
};
use brush_parser::word::{self, Parameter, ParameterExpr, WordPiece, WordPieceWithSource};
use brush_parser::{ParseError, Parser, ParserOptions, unquote_str};
use std::ops::Range;

/// 単純コマンドのコマンド名か引数。
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Word {
    /// 引用符も含めて書かれた通りの文字列。
    pub(crate) raw: String,
    /// 引用符を外した文字列。
    pub(crate) value: String,
    /// 元のコマンド文字列の中で、書かれた通りの文字列が占めるバイト位置。
    ///
    /// 位置を特定できなければ`None`。
    pub(crate) span: Option<Range<usize>>,
}

/// 解析したコマンド文字列。
#[derive(Debug, Default)]
pub(crate) struct Script {
    /// コマンド文字列に含まれる全ての単純コマンドの、コマンド名と引数。
    ///
    /// 複合コマンドの本体やコマンド置換の中の単純コマンドも、入れ子を解いて並べる。
    /// 変数代入とリダイレクトとプロセス置換は、単語には含めない。
    pub(crate) commands: Vec<Vec<Word>>,
    /// 解析できなかった部分があれば、最初に起きたエラーの説明。
    ///
    /// 解析できた部分の単純コマンドは`commands`に残る。
    pub(crate) parse_error: Option<String>,
}

/// パス付きで書かれたコマンド名からコマンド名本体を取り出す。
pub(crate) fn basename(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or(word)
}

fn parse_program(source: &str) -> Result<Program, ParseError> {
    Parser::new(source.as_bytes(), &ParserOptions::default()).parse_program()
}

/// 解析している最中のコマンド文字列。
///
/// コマンド置換の中身は、外側とは別のコマンド文字列として解析する。
struct Source<'s> {
    text: &'s str,
    /// 元のコマンド文字列の中で、このコマンド文字列が始まるバイト位置。
    ///
    /// 位置を特定できなければ`None`。
    offset: Option<usize>,
}

/// 中のコマンド置換を辿る対象の文字列。
///
/// 単語のほかに、ヒアドキュメントの本文や、パラメータ展開と算術式の中身がこれになる。
struct Expandable<'t> {
    text: &'t str,
    /// 元のコマンド文字列の中で、この文字列が始まるバイト位置。
    ///
    /// 位置を特定できなければ`None`。
    start: Option<usize>,
    /// 二重引用符の中と同じ規則で読むか。
    ///
    /// 二重引用符の中では、`'`は引用符ではなくただの文字で、`$(...)`は`'`に囲まれていても実行される。
    /// `${...}`の中身は、外側の規則をそのまま引き継ぐとは限らない。
    /// 展開の種類ごとの規則は`reads_operand_as_quoted`に、添字の規則は`parameter_expansion`にある。
    quoted: bool,
}

/// パラメータ展開の、パラメータより後ろを二重引用符の中と同じ規則で読むか。
///
/// `inherited`は、展開そのものが二重引用符の中に書かれているか。
/// bashは展開の種類によって、外側の引用符とは別の規則で中身を読む。
///
/// - `${x#pattern}`や`${x/pattern/string}`のようなパターンを取る展開は、
///   二重引用符の中に書かれていても、引用符の外と同じ規則で読む。
///   `"${x#'$(rm a)'}"`の`'`は引用符で、囲まれたコマンド置換は実行されない。
/// - `${x:offset:length}`の位置と長さは算術式なので、
///   二重引用符の外に書かれていても、二重引用符の中と同じ規則で読む。
///   `${x:'$(rm a)'}`の`'`はただの文字で、コマンド置換は実行される。
/// - `${x:-word}`のような他の展開は、外側の規則をそのまま引き継ぐ。
fn reads_operand_as_quoted(expr: &ParameterExpr, inherited: bool) -> bool {
    match expr {
        ParameterExpr::RemoveSmallestSuffixPattern { .. }
        | ParameterExpr::RemoveLargestSuffixPattern { .. }
        | ParameterExpr::RemoveSmallestPrefixPattern { .. }
        | ParameterExpr::RemoveLargestPrefixPattern { .. }
        | ParameterExpr::UppercaseFirstChar { .. }
        | ParameterExpr::UppercasePattern { .. }
        | ParameterExpr::LowercaseFirstChar { .. }
        | ParameterExpr::LowercasePattern { .. }
        | ParameterExpr::ReplaceSubstring { .. } => false,
        ParameterExpr::Substring { .. } => true,
        _ => inherited,
    }
}

/// `${x[index]}`のような添字付きのパラメータの、添字の文字列。
fn subscript(expr: &ParameterExpr) -> Option<&str> {
    let parameter = match expr {
        ParameterExpr::Parameter { parameter, .. }
        | ParameterExpr::UseDefaultValues { parameter, .. }
        | ParameterExpr::AssignDefaultValues { parameter, .. }
        | ParameterExpr::IndicateErrorIfNullOrUnset { parameter, .. }
        | ParameterExpr::UseAlternativeValue { parameter, .. }
        | ParameterExpr::ParameterLength { parameter, .. }
        | ParameterExpr::RemoveSmallestSuffixPattern { parameter, .. }
        | ParameterExpr::RemoveLargestSuffixPattern { parameter, .. }
        | ParameterExpr::RemoveSmallestPrefixPattern { parameter, .. }
        | ParameterExpr::RemoveLargestPrefixPattern { parameter, .. }
        | ParameterExpr::Substring { parameter, .. }
        | ParameterExpr::Transform { parameter, .. }
        | ParameterExpr::UppercaseFirstChar { parameter, .. }
        | ParameterExpr::UppercasePattern { parameter, .. }
        | ParameterExpr::LowercaseFirstChar { parameter, .. }
        | ParameterExpr::LowercasePattern { parameter, .. }
        | ParameterExpr::ReplaceSubstring { parameter, .. } => parameter,
        ParameterExpr::VariableNames { .. } | ParameterExpr::MemberKeys { .. } => return None,
    };
    match parameter {
        Parameter::NamedWithIndex { index, .. } => Some(index),
        Parameter::Positional(_)
        | Parameter::Special(_)
        | Parameter::Named(_)
        | Parameter::NamedWithAllIndices { .. } => None,
    }
}

impl Script {
    /// コマンド文字列をbashの文法として解析する。
    ///
    /// 解析できない部分があっても失敗はせず、
    /// 解析できた部分の単純コマンドと、最初に起きたエラーの説明を返す。
    pub(crate) fn parse(source: &str) -> Script {
        let mut script = Script::default();
        script.source(&Source {
            text: source,
            offset: Some(0),
        });
        script
    }

    fn source(&mut self, source: &Source) {
        match parse_program(source.text) {
            Ok(program) => self.program(&program, source),
            Err(error) => self.fail(&error),
        }
    }

    fn fail(&mut self, error: &dyn std::fmt::Display) {
        self.parse_error.get_or_insert_with(|| error.to_string());
    }

    fn program(&mut self, program: &Program, source: &Source) {
        for list in &program.complete_commands {
            self.list(list, source);
        }
    }

    fn list(&mut self, list: &CompoundList, source: &Source) {
        for item in &list.0 {
            self.pipeline(&item.0.first, source);
            for and_or in &item.0.additional {
                match and_or {
                    AndOr::And(pipeline) | AndOr::Or(pipeline) => self.pipeline(pipeline, source),
                }
            }
        }
    }

    fn pipeline(&mut self, pipeline: &ast::Pipeline, source: &Source) {
        for command in &pipeline.seq {
            self.command(command, source);
        }
    }

    fn command(&mut self, command: &Command, source: &Source) {
        match command {
            Command::Simple(simple) => self.simple(simple, source),
            Command::Compound(compound, redirects) => {
                self.compound(compound, source);
                for redirect in redirects.iter().flat_map(|list| &list.0) {
                    self.redirect(redirect, source);
                }
            }
            Command::Function(function) => {
                let FunctionBody(compound, _) = &function.body;
                self.compound(compound, source);
            }
        }
    }

    fn compound(&mut self, compound: &CompoundCommand, source: &Source) {
        match compound {
            CompoundCommand::Arithmetic(command) => self.arithmetic(&command.expr),
            CompoundCommand::ArithmeticForClause(clause) => {
                let exprs = [&clause.initializer, &clause.condition, &clause.updater];
                for expr in exprs.into_iter().flatten() {
                    self.arithmetic(expr);
                }
                self.list(&clause.body.list, source);
            }
            CompoundCommand::BraceGroup(group) => self.list(&group.list, source),
            CompoundCommand::Subshell(subshell) => self.list(&subshell.list, source),
            CompoundCommand::ForClause(clause) => {
                for value in clause.values.iter().flatten() {
                    self.word(value, source);
                }
                self.list(&clause.body.list, source);
            }
            CompoundCommand::CaseClause(clause) => {
                self.word(&clause.value, source);
                for case in &clause.cases {
                    for pattern in &case.patterns {
                        self.word(pattern, source);
                    }
                    if let Some(list) = &case.cmd {
                        self.list(list, source);
                    }
                }
            }
            CompoundCommand::IfClause(clause) => {
                self.list(&clause.condition, source);
                self.list(&clause.then, source);
                for else_clause in clause.elses.iter().flatten() {
                    if let Some(condition) = &else_clause.condition {
                        self.list(condition, source);
                    }
                    self.list(&else_clause.body, source);
                }
            }
            CompoundCommand::WhileClause(clause) | CompoundCommand::UntilClause(clause) => {
                self.list(&clause.0, source);
                self.list(&clause.1.list, source);
            }
            CompoundCommand::Coprocess(coprocess) => self.command(&coprocess.body, source),
            CompoundCommand::ExtendedTest(test) => self.extended_test(&test.expr, source),
        }
    }

    fn extended_test(&mut self, expr: &ExtendedTestExpr, source: &Source) {
        match expr {
            ExtendedTestExpr::And(left, right) | ExtendedTestExpr::Or(left, right) => {
                self.extended_test(left, source);
                self.extended_test(right, source);
            }
            ExtendedTestExpr::Not(inner) | ExtendedTestExpr::Parenthesized(inner) => {
                self.extended_test(inner, source);
            }
            ExtendedTestExpr::UnaryTest(_, word) => {
                self.word(word, source);
            }
            ExtendedTestExpr::BinaryTest(_, left, right) => {
                self.word(left, source);
                self.word(right, source);
            }
        }
    }

    fn simple(&mut self, simple: &SimpleCommand, source: &Source) {
        let mut words = Vec::new();
        for item in simple.prefix.iter().flat_map(|prefix| &prefix.0) {
            self.item(item, source, &mut words);
        }
        if let Some(name) = &simple.word_or_name {
            words.push(self.word(name, source));
        }
        for item in simple.suffix.iter().flat_map(|suffix| &suffix.0) {
            self.item(item, source, &mut words);
        }
        self.commands.push(words);
    }

    fn item(&mut self, item: &CommandPrefixOrSuffixItem, source: &Source, words: &mut Vec<Word>) {
        match item {
            CommandPrefixOrSuffixItem::Word(word) => words.push(self.word(word, source)),
            CommandPrefixOrSuffixItem::AssignmentWord(assignment, word) => {
                self.word(word, source);
                self.assignment_subscripts(assignment);
            }
            CommandPrefixOrSuffixItem::IoRedirect(redirect) => self.redirect(redirect, source),
            CommandPrefixOrSuffixItem::ProcessSubstitution(_, subshell) => {
                self.list(&subshell.list, source);
            }
        }
    }

    /// 代入の添字のうち、単語の全体を辿るだけでは見つからないコマンド置換を辿る。
    ///
    /// `x['$(rm a)']=1`や`x+=(['$(rm a)']=1)`の添字は、通常の配列なら算術式として評価されて、
    /// `'`に囲まれたコマンド置換も実行される。
    /// 代入の単語は引用符の外の規則で辿るので、`'`を含む添字だけをここで辿り直す。
    /// `${x[...]}`の添字と同じ理由で、中は位置を特定できないものとして扱う。
    ///
    /// `echo x['$(rm a)']=1`のような、代入に見えるだけの引数も構文木では同じ形になる。
    /// この`rm`は実行されないが、区別せずに書き換えない側へ倒す。
    fn assignment_subscripts(&mut self, assignment: &Assignment) {
        let name = match &assignment.name {
            AssignmentName::ArrayElementName(_, index) => Some(index.as_str()),
            AssignmentName::VariableName(_) => None,
        };
        let keys = match &assignment.value {
            AssignmentValue::Array(elements) => elements.as_slice(),
            AssignmentValue::Scalar(_) => &[],
        };
        let keys = keys
            .iter()
            .filter_map(|(key, _)| Some(key.as_ref()?.value.as_str()));
        for subscript in name.into_iter().chain(keys) {
            if subscript.contains('\'') {
                self.expansions(&Expandable {
                    text: subscript,
                    start: None,
                    quoted: true,
                });
            }
        }
    }

    fn redirect(&mut self, redirect: &IoRedirect, source: &Source) {
        match redirect {
            IoRedirect::File(
                _,
                _,
                IoFileRedirectTarget::Filename(word) | IoFileRedirectTarget::Duplicate(word),
            )
            | IoRedirect::OutputAndError(word, _)
            | IoRedirect::HereString(_, word) => {
                self.word(word, source);
            }
            IoRedirect::File(_, _, IoFileRedirectTarget::ProcessSubstitution(_, subshell)) => {
                self.list(&subshell.list, source);
            }
            IoRedirect::File(_, _, IoFileRedirectTarget::Fd(_)) => {}
            // 終端の語に引用符が付いたヒアドキュメントの本文は展開されないので、ただの文字列。
            IoRedirect::HereDocument(_, document) => {
                if document.requires_expansion {
                    self.heredoc_body(&document.doc, source);
                }
            }
        }
    }

    /// 元のコマンド文字列の中で単語が占める位置を求める。
    ///
    /// brush-parserが返す単語の文字列は、行の継続(`\`と改行)が取り除かれている。
    /// 書かれた通りの文字列と一致しない単語は、位置を特定できないものとして扱う。
    fn span(word: &ast::Word, source: &Source) -> Option<Range<usize>> {
        let local = word
            .loc
            .as_ref()
            .map(|loc| loc.start.byte_offset..loc.end.byte_offset)
            .filter(|span| source.text.get(span.clone()) == Some(word.value.as_str()))?;
        let offset = source.offset?;
        Some(offset + local.start..offset + local.end)
    }

    /// 単語の位置を求めて、単語の中のコマンド置換を解析して辿る。
    fn word(&mut self, word: &ast::Word, source: &Source) -> Word {
        let span = Self::span(word, source);
        self.expansions(&Expandable {
            text: &word.value,
            start: span.as_ref().map(|span| span.start),
            quoted: false,
        });
        Word {
            raw: word.value.clone(),
            value: unquote_str(&word.value),
            span,
        }
    }

    /// 展開されるヒアドキュメントの本文の中のコマンド置換を辿る。
    fn heredoc_body(&mut self, body: &ast::Word, source: &Source) {
        self.expansions(&Expandable {
            text: &body.value,
            start: Self::span(body, source).map(|span| span.start),
            quoted: true,
        });
    }

    /// `(( ... ))`の算術式の中のコマンド置換を辿る。
    ///
    /// 構文木は式が書かれた位置を持たないので、中の単語は位置を特定できない。
    fn arithmetic(&mut self, expr: &UnexpandedArithmeticExpr) {
        self.expansions(&Expandable {
            text: &expr.value,
            start: None,
            quoted: true,
        });
    }

    /// 文字列を構成要素に分解して、中のコマンド置換を辿る。
    fn expansions(&mut self, target: &Expandable) {
        let options = ParserOptions::default();
        let pieces = if target.quoted {
            word::parse_heredoc(target.text, &options)
        } else {
            word::parse(target.text, &options)
        };
        match pieces {
            Ok(pieces) => self.pieces(target, &pieces, target.quoted),
            Err(error) => self.fail(&error),
        }
    }

    /// `$(...)`とバッククォートのコマンド置換の中身を、コマンド文字列として解析して辿る。
    ///
    /// `${x:-$(rm a)}`や`$(( $(rm a) ))`のように、
    /// パラメータ展開と算術式の中に入れ子になったコマンド置換も辿る。
    ///
    /// `pieces`は`target`の文字列を分解した構成要素で、
    /// `quoted`は`pieces`が二重引用符の中にあるか。
    fn pieces(&mut self, target: &Expandable, pieces: &[WordPieceWithSource], quoted: bool) {
        for piece in pieces {
            // 構成要素から外側の記号を外した、書かれた通りの中身。
            let enclosed = |open: &str, close: &str| {
                let text = target
                    .text
                    .get(piece.start_index..piece.end_index)?
                    .strip_prefix(open)?
                    .strip_suffix(close)?;
                let start = target
                    .start
                    .map(|start| start + piece.start_index + open.len());
                Some(Expandable {
                    text,
                    start,
                    quoted,
                })
            };
            match &piece.piece {
                WordPiece::DoubleQuotedSequence(inner)
                | WordPiece::GettextDoubleQuotedSequence(inner) => {
                    self.pieces(target, inner, true);
                }
                WordPiece::CommandSubstitution(text) => {
                    self.command_substitution(text, enclosed("$(", ")").as_ref());
                }
                WordPiece::BackquotedCommandSubstitution(text) => {
                    self.command_substitution(text, enclosed("`", "`").as_ref());
                }
                // 構文木は展開の種類ごとに形が違うので、
                // 書かれた通りの中身を文字列として分解し直して、種類を問わずに辿る。
                // `$x`のように波括弧の無い展開は、中にコマンド置換を書けない。
                WordPiece::ParameterExpansion(expr) => {
                    if let Some(inner) = enclosed("${", "}") {
                        self.parameter_expansion(expr, &inner);
                    }
                }
                // 算術式の中は、二重引用符の中と同じ規則で展開される。
                WordPiece::ArithmeticExpression(expr) => match enclosed("$((", "))") {
                    Some(inner) => self.expansions(&Expandable {
                        quoted: true,
                        ..inner
                    }),
                    None => self.arithmetic(expr),
                },
                WordPiece::Text(_)
                | WordPiece::SingleQuotedText(_)
                | WordPiece::AnsiCQuotedText(_)
                | WordPiece::TildeExpansion(_)
                | WordPiece::EscapeSequence(_) => {}
            }
        }
    }

    /// `${...}`の中身の中のコマンド置換を辿る。
    ///
    /// `inner`は`${`と`}`を外した、書かれた通りの中身。
    /// 添字と、添字より後ろとで、`'`を引用符として読むかが違うので、分けて辿る。
    fn parameter_expansion(&mut self, expr: &ParameterExpr, inner: &Expandable) {
        let operand_quoted = reads_operand_as_quoted(expr, inner.quoted);
        let Some(index) = subscript(expr) else {
            self.expansions(&Expandable {
                quoted: operand_quoted,
                ..*inner
            });
            return;
        };
        // パラメータの名前は`[`を含まないので、最初の`[`の直後から添字が始まる。
        let range = inner.text.find('[').and_then(|open| {
            let range = open + 1..(open + 1).checked_add(index.len())?;
            let closed = inner.text.get(range.end..)?.starts_with(']');
            (closed && inner.text.get(range.clone()) == Some(index)).then_some(range)
        });
        // 通常の配列の添字は算術式なので、外側の規則に関係なく`'`はただの文字で、
        // 囲まれたコマンド置換も実行される。
        // 連想配列の添字では`'`は引用符で、囲まれたコマンド置換は実行されない。
        // どちらの配列かは分からないので、`'`を含む添字の中は位置を特定できないものとして扱う。
        // 中の`rm`を書き換えることも、他の`rm`だけを書き換えることもしないため。
        let index_start = range
            .as_ref()
            .filter(|_| !index.contains('\''))
            .and_then(|range| Some(inner.start? + range.start));
        self.expansions(&Expandable {
            text: index,
            start: index_start,
            quoted: true,
        });
        // 添字より後ろ。書かれた通りの中身から添字を切り出せなければ、中身の全体を辿る。
        let rest_start = range.map_or(0, |range| range.end);
        if let Some(rest) = inner.text.get(rest_start..) {
            self.expansions(&Expandable {
                text: rest,
                start: inner.start.map(|start| start + rest_start),
                quoted: operand_quoted,
            });
        }
    }

    /// コマンド置換の中身をコマンド文字列として解析して辿る。
    ///
    /// `written`は書かれた通りの中身。
    /// brush-parserは、入れ子のバッククォートのエスケープを外した中身を返す。
    /// 中身が書かれた通りの文字列と一致する場合だけ、位置を引き継ぐ。
    fn command_substitution(&mut self, text: &str, written: Option<&Expandable>) {
        let offset = written
            .filter(|written| written.text == text)
            .and_then(|written| written.start);
        self.source(&Source { text, offset });
    }
}
