# log-analyzer

Extract key information from verbose command output while keeping main conversation context lean.

長大なコマンド出力やログファイルから重要情報を抽出するClaude Codeプラグインです。
メイン会話のコンテキスト消費を抑えたい場合に使用します。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install log-analyzer@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "log-analyzer@konoka": true
  }
}
```

## セットアップ

このプラグインはログファイルを、
作業ディレクトリの下にタイムスタンプ付きのサブディレクトリを作成して保存します。
作業ディレクトリの場所は以下の順に決まります。

- Claude Codeのセッションのスクラッチパッドが見つかれば、その中の`coding-agent-work/log-analyzer/`
- OpenCodeのセッションであれば、OpenCodeの一時ディレクトリの中の`coding-agent-work/log-analyzer/<セッションID>/`
- それ以外では、以下のうち最初にあるものの中の`coding-agent-work/log-analyzer/`
  - `$RUNNER_TEMP` (GitHub Actions環境)
  - `$XDG_RUNTIME_DIR`
  - OSの一時ディレクトリ(`$TMPDIR`、無ければ`/tmp`)

### Claude Codeのスクラッチパッド

Claude Codeはセッションごとのスクラッチパッドの中を、
権限確認なしで読み書きさせてくれます。
スクラッチパッドがあるセッションでは設定は要りません。

スクラッチパッドは`/tmp/claude-<uid>/<プロジェクト>/<セッションID>/scratchpad/`のような場所にあります。
パスを直接指す環境変数は無いので、
`$CLAUDE_CODE_SESSION_ID`の値でこの形のディレクトリを探します。
`$CLAUDE_CODE_TMPDIR`が設定されていれば、
`/tmp`の代わりにその下を探します。

`claude -p`の非対話モードにはスクラッチパッドがありません。
claude.aiのアカウントではなくAPIキーでサインインしている場合や、
BedrockなどのAnthropic API以外を使っている場合にもありません。
これらの場合は`$XDG_RUNTIME_DIR`などに戻ります。

### OpenCodeの一時ディレクトリ

OpenCodeにはセッションごとの一時ディレクトリが無く、
全セッションで共有する`/tmp/opencode/`があるので、
その下を`$OPENCODE_SESSION_ID`の値で分けます。
OpenCodeは既定で外部ディレクトリへの読み書きを許可しているので、
既定の設定なら権限確認は出ません。

### スクラッチパッドが無い場合の自動承認ディレクトリ

スクラッチパッドが無いClaude Codeのセッションでも権限確認を省きたい場合は、
`coding-agent-work`をClaude Codeの自動承認ディレクトリに追加してください。

まず`$XDG_RUNTIME_DIR`の値を確認します。

```bash
echo $XDG_RUNTIME_DIR
```

典型的なデフォルト値:

| ディストリビューション                     | パス                                   |
| ------------------------------------------ | -------------------------------------- |
| systemd搭載Linux (NixOS, Ubuntu, Fedora等) | `/run/user/<uid>`                      |
| macOS                                      | 未設定(OSの一時ディレクトリに戻ります) |

`~/.claude/settings.json`に以下を追加してください。
`<uid>`は`id -u`の出力に置き換えてください。

```json
{
  "permissions": {
    "additionalDirectories": ["/run/user/<uid>/coding-agent-work/"]
  }
}
```

現時点ではClaude Codeの`additionalDirectories`は環境変数を展開しないため、
絶対パスで指定する必要があります。

### 権限の検証

`/tmp`のように他のユーザと共有するディレクトリの下でも安全に使えるように、
`coding-agent-work`とその下の`log-analyzer`が、
自分の所有する実ディレクトリで他のユーザから書き込めないことを検証します。
スクラッチパッドを使う場合は`claude-<uid>`からスクラッチパッドまでの各ディレクトリを、
OpenCodeの一時ディレクトリを使う場合は`opencode`のディレクトリも同じように検証します。
検証に失敗した場合は、他のユーザに先回りで作成された恐れがあるので、
何も書き込まずにエラーで終了します。

## 使い方

Claude Codeがlog-analyzerスキルを自動的に利用可能になります。
ビルドログやテスト出力など長大なコマンド出力の解析が必要な場面で、
`context: fork`と`background: true`により、
メインのコンテキストから分離されたサブエージェントとしてバックグラウンドで実行されます。

## 動作

1. ログを取得
   - コマンドを実行する場合は、出力を作業ディレクトリの下のタイムスタンプ付きサブディレクトリに保存
   - 既存のログファイルを解析する場合は、保存せずにそのファイルを直接読み込み
2. ログ全体を解析
3. ログファイルのパスと、重大度別に整理したレポートを報告

## レポート構造

| 重大度 | 内容                               |
| ------ | ---------------------------------- |
| エラー | 対処が必要な致命的な問題           |
| 警告   | 確認すべき潜在的な問題             |
| 情報   | 関連する可能性のある注目すべき情報 |

## ライセンス

Apache-2.0
