# programming-tasuke

General-purpose programming guidance for AI coding assistants.

特定の言語やエコシステムに依存しない、
汎用的なプログラミングのガイダンスを提供するClaude Codeプラグインです。

- 命名規則
- 関数やモジュールへの分け方
- コマンドの使い分け
- GitHubアクセス方法
- エラー処理
- HTTPのステータスの判定
- テスト方針
- 何も見ないまま通る検査の避け方
- 設定を足す基準
- 入れないと決めた対策の残し方
- 前提に反するものの扱い
- `.gitignore`の生成
- 固定したリビジョンの更新
- JSONやYAMLの処理
- 文書や構造化データの変換の組み立て方
- 保存したPIDへのシグナルの送り方
- ディレクトリの丸ごとの置き換え方
- sopsで暗号化されたシークレットの取り扱い
- 外部のAPIやライブラリの挙動の確かめ方

など、
おおよその開発環境で共通して役立つ知識を扱います。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install programming-tasuke@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "programming-tasuke@konoka": true
  }
}
```

## 提供される機能

### スキル(背景知識)

汎用プログラミングの知識をスキルとして提供します。
Claudeが関連するコンテキストを検出すると自動的に参照するため、
ユーザーが明示的に呼び出す必要はありません。

| スキル                     | 内容                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `broken-invariant-fails`   | 前提に反する紛れ込みを除外や`.gitignore`で吸収せず、エラーで止める                               |
| `command`                  | `cat`, `find`, `grep`, `head`, `tail`の代替の推奨とコマンド出力の切り出しと`rm`の禁止            |
| `comparison-operator`      | 比較は`<`や`<=`を優先し、左から右へ値が大きくなるように書く                                      |
| `explain-omission`         | 入れないと決めた対策は、PRの後にも残すか、どこへ残すか、何を条件に見直すかを決める               |
| `explain-setting`          | 環境変数や設定のフラグは、何を解決するのかを説明できるものだけを足す                             |
| `generate-gitignore`       | `.gitignore`は手で書かずに`gh repo gitignore view`で生成して、コマンドをコメントに残す           |
| `github`                   | GitHubの情報取得・操作で直接URLを叩かずMCPや`gh` CLIを推奨                                       |
| `http-status`              | HTTPのステータスは期待する成功と既知の失敗だけを判定して、それ以外は不明として扱う               |
| `naming-rule`              | `common`や`util`など意味のない単語の禁止、原形単数の推奨                                         |
| `no-section-comment`       | ファイルや関数の中を区切りのコメントで分けず、関数やモジュールに分けて名前で表す                 |
| `non-vacuous-check`        | 検査が通っていても何も見ていない形を避け、対象が空でないことと読み先を確かめる                   |
| `prefer-jq`                | JSONの読み取りや変換にPythonなどではなく`jq`を使う                                               |
| `prefer-yq`                | YAMLやXMLやTOMLやCSVの読み取りや変換に`yq`を使う                                                 |
| `replace-directory`        | ディレクトリの丸ごとの置き換えはアトミックな交換を優先し、消す前に自分の管理下かを確かめる       |
| `signal-saved-pid`         | 保存したPIDへシグナルを送る前に、そのプロセスがまだ動いていて同じプロセスかを確かめる            |
| `sops`                     | sopsで暗号化されたシークレットを会話に出さず、復号できない環境でも`.envrc`を止めない             |
| `test`                     | テストコードを安易に変更しない、テストデータに依存した実装をしない                               |
| `typed-tree-transform`     | 文書や構造化データは文字列やDOMのまま加工せず、型のある木へ読んで書き換え、最後に1回だけ書き出す |
| `update-pinned-revision`   | 固定したリビジョンは中身が同じでも最新へ進め、改名されたリポジトリ名を揃える                     |
| `use-error-info`           | catchやcaseで受け取ったエラーデータをログ等に活用し、シェルの失敗も黙って握り潰さない            |
| `verify-upstream-behavior` | 文書化されていないAPIやライブラリの挙動は、使う版のソースか実物で確かめて根拠を残す              |

### 関連プラグイン

`rm`を`trash`に自動書き換えするPreToolUseフックは別プラグイン[rm-to-trash](../rm-to-trash/README.md)に切り出されています。
本プラグインは汎用的なプログラミング指針のみを扱うため、
自動書き換えが必要な場合はrm-to-trashも併せて有効化してください。

## ライセンス

Apache-2.0
