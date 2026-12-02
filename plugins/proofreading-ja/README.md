# proofreading-ja

Fix typos, grammar, readability, and notation consistency in Japanese text, and provide notation rules for writing Japanese text. Use when the user wants to proofread or edit Japanese text.

日本語文章の校正・推敲を行うClaude Codeプラグインです。
日本語の文章を書く時に従う表記の規則も提供します。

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

## 使い方

Claude Codeで`/proofreading-ja`スキルを呼び出してください。
校正する対象は、スキルの引数や会話の中で指定できます。

## 表記の規則のスキル(背景知識)

日本語の文章を書く時と校正する時に従う表記の規則を、スキルとして提供します。
Claudeが関連するコンテキストを検出すると自動的に参照するため、
ユーザが明示的に呼び出す必要はありません。

`/proofreading-ja`スキルの校正のほかに、
[commitプラグイン](../commit/README.md)のcommit-styleスキルからも参照されます。
コミットメッセージやPRを書く時にも、同じ規則が適用されます。

| スキル                       | 内容                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `technical-term-translation` | 英語の技術用語を不自然な直訳にせず、その分野で定着した語か具体的な説明で書く |

## ライセンス

Apache-2.0
