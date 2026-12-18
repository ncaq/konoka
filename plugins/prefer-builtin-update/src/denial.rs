//! 拒否する操作の種類と、モデルに提示する拒否理由の文面。
//!
//! 拒否理由は再試行の直前に読まれるので、
//! 禁止文と、代わりに使う組み込みツールの案内だけで構成する。
//! 理由の説明やスクリプトファイルの案内は、
//! 長くなるうえにスクリプトを書く呼び水になるので載せない。

/// 代わりに使う組み込みツール。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tool {
    Read,
    Edit,
    Write,
}

impl Tool {
    /// ツールの案内文。
    fn guidance(self) -> &'static str {
        match self {
            // パイプで出力を加工するだけの場合は読むファイルが無いので、
            // コマンドの出力も加工せずに全体を読むことを書く。
            Tool::Read => concat!(
                "Use the Read tool to view files. ",
                "Read the whole file or command output unless it is huge.",
            ),
            Tool::Edit => "Use the Edit tool to modify files.",
            Tool::Write => "Use the Write tool to create or fully rewrite files.",
        }
    }
}

/// フックが拒否する操作。
///
/// `command`は理由文に載せるコマンド名で、
/// モデルが実行しようとしたコマンドの写しに限る。
/// 誤検知の時に何に当たったのかを分かるようにするため。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denial<'s> {
    /// sedやawkの使用。
    SedOrAwk {
        /// in-place編集やリダイレクトでファイルへ書き込む。
        writes_file: bool,
    },
    /// `perl -i`のようなin-place編集。
    InPlaceEdit { command: &'s str },
    /// grepなどの出力のファイルへの書き込み。
    FilterOutputToFile { command: &'s str },
    /// catとヒアドキュメントによるファイルの作成。
    HeredocFile,
    /// スクリプト処理系のワンライナーによるファイルへの書き込み。
    WriteOneLiner { command: &'s str },
    /// スクリプトの本文を引数で渡すインラインスクリプト。
    InlineScript { command: &'s str, flag: &'s str },
    /// スクリプトの本文を標準入力で渡すインラインスクリプト。
    StdinScript { command: &'s str },
}

impl Denial<'_> {
    /// 禁止文。
    ///
    /// 代わりに使う手段として言語や処理系の名前を挙げない。
    /// まだ試していない処理系へ乗り換えさせないため。
    /// 禁止の対象を示す名前は載せてよい。
    /// sedとawkは片方からもう片方へ乗り換えないように両方を書き、
    /// それ以外は実行しようとしたコマンドの写しを載せる。
    fn prohibition(&self) -> String {
        match self {
            Denial::SedOrAwk { .. } => "Do not use sed or awk for any purpose.".to_owned(),
            Denial::InPlaceEdit { command } => {
                format!("Do not edit files in place with `{command} -i`.")
            }
            Denial::FilterOutputToFile { command } => {
                format!("Do not write `{command}` output to files.")
            }
            Denial::HeredocFile => "Do not create files with heredocs.".to_owned(),
            Denial::WriteOneLiner { command } => {
                format!("Do not write files with a `{command}` one-liner.")
            }
            Denial::InlineScript { command, flag } => {
                inline_script_prohibition(&format!("`{command} {flag}`"))
            }
            Denial::StdinScript { command } => {
                inline_script_prohibition(&format!("`{command}` reading stdin"))
            }
        }
    }

    /// 代わりに使うツール。
    ///
    /// インラインスクリプトは目的が分からないので、ツールを案内しない。
    fn tools(&self) -> &'static [Tool] {
        match self {
            Denial::SedOrAwk { writes_file: false } => &[Tool::Read],
            Denial::SedOrAwk { writes_file: true }
            | Denial::InPlaceEdit { .. }
            | Denial::FilterOutputToFile { .. } => &[Tool::Edit],
            Denial::HeredocFile => &[Tool::Write],
            Denial::WriteOneLiner { .. } => &[Tool::Edit, Tool::Write],
            Denial::InlineScript { .. } | Denial::StdinScript { .. } => &[],
        }
    }

    /// モデルに提示する拒否理由。
    pub fn reason(&self) -> String {
        self.tools()
            .iter()
            .fold(self.prohibition(), |reason, tool| {
                format!("{reason} {}", tool.guidance())
            })
    }
}

/// インラインスクリプトの禁止文。
///
/// 書き方を変えただけの別のインラインスクリプトで再試行させないように、
/// 本文の渡し方を問わず拒否することを書く。
fn inline_script_prohibition(matched: &str) -> String {
    format!(
        concat!(
            "Do not run inline scripts ({}), ",
            "whether passed as an argument, a heredoc, or a pipe.",
        ),
        matched,
    )
}
