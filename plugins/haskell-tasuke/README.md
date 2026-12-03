# haskell-tasuke

Haskell開発のためのClaude Codeプラグインです。

Haskellの知識をカバーしたり、
Haskell開発のためのツールを提供します。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install haskell-tasuke@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "haskell-tasuke@konoka": true
  }
}
```

## 提供される機能

### 知識スキル

Haskell開発の知識をカバーします。

| スキル                | 内容                                                           |
| --------------------- | -------------------------------------------------------------- |
| `applicative`         | 依存の無い処理を`<$>`と`<*>`のアプリカティブスタイルで書く方針 |
| `bracket`             | `bracket`やwith系関数でリソース解放を確実にする方針            |
| `cabal-command`       | 開発時のcabalビルド・テストのコマンドの方針                    |
| `exception`           | 例外処理とエラー伝播の方針                                     |
| `export`              | モジュールのexportの使用方針                                   |
| `function-result`     | 関数の最後の値を`void`などで捨てない方針                       |
| `io-monad`            | `IO`を直接使わず`MonadIO`/`MonadUnliftIO`を使う方針            |
| `language-extensions` | Haskellの言語拡張・言語バージョン                              |
| `lens`                | lensライブラリの使い方とフィールドアクセスの方針               |
| `logger`              | 進捗の報告を`putStrLn`ではなくロガーで出す方針                 |
| `low-level`           | Foreignや内部モジュールなどの低レベルな操作を避ける方針        |
| `main-module`         | `main`を`app/Main.hs`だけに置く方針                            |
| `megaparsec`          | 複雑な文字列のパースをmegaparsecで書く方針                     |
| `module-split`        | モジュールを細かく分け例外型を専用のモジュールに置く方針       |
| `mutable`             | `IORef`などを避けスレッド間通信はSTMを使う方針                 |
| `partial-function`    | `fromJust`や`head`など部分関数を禁止する                       |
| `string`              | `String`を避け`Text`や`ByteString`を使い分ける方針             |
| `template-haskell`    | Template Haskellの`mkName`と`newName`の使い分け                |
| `test-equal`          | `Either`などのテストは値を直接比較する方針                     |
| `test-module-name`    | テストモジュールを`Spec`接尾辞で同じ名前空間に置く             |
| `thread-delay`        | `threadDelay`の乱用を避け同期変数やretryを使う方針             |
| `unsafe`              | `unsafePerformIO`など`unsafe`接頭辞の関数を禁止する            |
| `warning`             | GHCやhlintの警告を安易に無効化しない方針                       |

知識スキルはClaudeが関連するコンテキストを検出すると自動的に参照します。

### 呼び出しスキル

Haskell開発のためのツールを提供します。

| スキル                   | 内容                                                           |
| ------------------------ | -------------------------------------------------------------- |
| `bump-cabal-index-state` | Cabalプロジェクトの`index-state`を最新に更新し、PR作成まで行う |

`bump-cabal-index-state`は`/bump-cabal-index-state`のように明示的に呼び出して使用します。

## ライセンス

Apache-2.0
