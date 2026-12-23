# fsharp-tasuke

F#開発のためのClaude Codeプラグインです。

F#の書き方の方針と、
dotnetやF#アナライザーのコマンドの知識をカバーします。

## fsharp-lspとの住み分け

[fsharp-lsp](../fsharp-lsp/README.md)は、
F#の言語サーバfsautocomplete(FSAC)をClaude Codeへ接続して、
診断・定義ジャンプ・参照検索・hoverを提供します。

fsharp-tasukeは言語サーバを使わず、
書き方の方針とコマンドの知識をスキルとして提供します。
両方を併用できます。

`analyzer-lint`スキルは、
fsharp-lspでセッションに届くFSACの診断(未使用open・冗長な修飾子・未使用宣言)を、
CLIのリントでも検査する方法を扱います。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install fsharp-tasuke@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "fsharp-tasuke@konoka": true
  }
}
```

## 提供される機能

### 知識スキル

F#開発の知識をカバーします。

| スキル                  | 内容                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `analyzer-lint`         | F#アナライザーによるリントの実行・抑制・導入と、FSACの診断の再現                   |
| `bounded-parallel-task` | 並列の処理を`Parallel.ForEachAsync`で同時実行数を絞り最初の失敗で止める方針        |
| `cli-argument`          | コマンドライン引数をArguの判別共用体として名前付きのオプションで宣言する方針       |
| `closed-variant`        | 閉じた種別の集合を判別共用体で表し組み立てる場所の間で共有する方針                 |
| `discriminated-union`   | 判別共用体のケース名の衝突を`RequireQualifiedAccess`ではなくモジュールで分ける方針 |
| `dotnet-command`        | dotnetのビルド・テスト・実行とFantomasの整形、NixのNuGetロックの更新               |
| `external-process`      | 外部のコマンドを`Process`の手書きではなくCliWrapで起動し引数をリストで渡す方針     |
| `fold-state`            | 持ち回る状態を`mutable`ではなく畳み込みの状態として書く方針                        |
| `http-client-retry`     | HTTPの取得で失敗を分類し繰り返してよい操作だけをPollyでやり直す方針                |
| `json-record`           | JSONをFSharp.SystemTextJsonでレコードとの対応として読み書きする方針                |
| `markdown-ast`          | Markdownのリンクや見出しを文字列の操作ではなくMarkdigの構文木から読む方針          |
| `parser-combinator`     | 文字列の形の判定と書き換えを正規表現ではなくXParsecで書く方針                      |
| `pure-core-io-shell`    | 変換を値から値への関数にして入出力を薄い殻へ集める方針                             |
| `structured-exceptions` | 失敗を名前付きフィールドの例外で表し文面を最上位の1箇所で整形する方針              |
| `typed-path`            | パスをSingulink.IO.FileSystemの型で持ち型付きの`+`で結合する方針                   |
| `yaml-record`           | YAMLをYamlDotNetでレコードとの対応として読み必須の項目を自分で確かめる方針         |

知識スキルはClaudeが関連するコンテキストを検出すると自動的に参照します。

## ライセンス

Apache-2.0
