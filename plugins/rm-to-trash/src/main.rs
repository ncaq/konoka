//! rm-to-trashのフックとして起動されるエントリポイント。
//!
//! 標準入力と標準出力を`rm_to_trash::run`へ渡すだけで、
//! 異常なことが発生した場合はパニックしてエラーメッセージを出力します。

fn main() {
    rm_to_trash::run(std::io::stdin().lock(), std::io::stdout().lock())
        .expect("failed to rewrite rm command");
}
