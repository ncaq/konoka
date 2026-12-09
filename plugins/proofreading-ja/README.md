# proofreading-ja

Fix typos, grammar, readability, and notation consistency in Japanese text. Use when the user wants to proofread or edit Japanese text.

日本語文章の校正・推敲を行うClaude Codeプラグインです。

- 誤字脱字
- 文法・表現
- 読みやすさ
- 表記統一
- 技術的正確性

などの観点で文章を校正し、
見つけた問題はその場でファイルを編集して直します。
校正する対象を指定しなかった場合は、
gitログから最新の記事ファイルを自動特定します。
修正がなくなるまで反復的に校正を行います。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install proofreading-ja@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "proofreading-ja@konoka": true
  }
}
```

## 要件

- [commitプラグイン](../commit/README.md)。
  英語の技術用語の訳し方の規則を、commitプラグインのcommit-styleスキルから参照するため、
  プラグインの依存関係として指定しています。

## 使い方

Claude Codeで`/proofreading-ja`スキルを呼び出してください。
校正する対象は、スキルの引数や会話の中で指定できます。

## ライセンス

Apache-2.0
