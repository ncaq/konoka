# python-tasuke

Python best practices and guidance for AI coding assistants.

Python開発のためのガイダンスを提供するClaude Codeプラグインです。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install python-tasuke@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "python-tasuke@konoka": true
  }
}
```

## 提供される機能

### スキル(背景知識)

Python開発の知識をスキルとして提供します。
Claudeが関連するコンテキストを検出すると自動的に参照するため、
ユーザーが明示的に呼び出す必要はありません。

| スキル            | 内容                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `type-annotation` | 小さなスクリプトでも型注釈を書き、ジェネリクスは要素の型まで書く |

## ライセンス

Apache-2.0
