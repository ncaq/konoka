//! prefer-builtin-updateのフックとして起動されるエントリポイント。
//!
//! 標準入力と標準出力をライブラリの`run`へ繋ぐ。

/// 標準入力からフックの入力を読み込んで、必要なら標準出力に判断のJSONを出力します。
/// 異常なことが発生した場合はパニックしてエラーメッセージを出力します。
fn main() {
    prefer_builtin_update::run(std::io::stdin().lock(), std::io::stdout().lock())
        .expect("failed to process hook input");
}
