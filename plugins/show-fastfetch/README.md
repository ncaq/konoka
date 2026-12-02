# show-fastfetch

セッションの開始時に[fastfetch](https://github.com/fastfetch-cli/fastfetch)の実行結果をClaudeに見せるClaude Codeプラグインです。

Claudeは、自分がどのマシンのどのOSで動いているのかを知らないまま作業を始めます。
そのため、もうサーバで動いているのにそのサーバへsshしようとしたり、
使っているOSに合わないコマンドを実行しようとしたりすることがあります。
最初にホスト名やOSやハードウェアの情報を見せて、これを防ぎます。

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install show-fastfetch@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "show-fastfetch@konoka": true
  }
}
```

## 提供される機能

SessionStartフックで`fastfetch`を実行して、
その出力をClaudeのコンテキストに入れます。

実行するのは、セッションを新しく始めた時(`startup`)と、`/clear`した時(`clear`)です。
セッションを再開した時(`resume`)は、
以前の実行結果が会話に残っているので実行しません。
コンテキストを圧縮した時(`compact`)にも実行しません。

表示する項目は、ユーザのfastfetchの設定(`~/.config/fastfetch/config.jsonc`など)に従います。
見せたい項目を変えたい場合は、fastfetchの設定を変えてください。
ただし出力を読むのはClaudeなので、
ロゴと色見本(`colors`モジュール)は設定に関わらず出力しません。

`fastfetch`コマンドが必要です。
Nix flakeのパッケージにはfastfetchを同梱しているので、
home-managerモジュールなどでパッケージを使う場合は、別にインストールする必要はありません。
`PATH`に`fastfetch`がある場合は、同梱のものではなくそちらを使います。

## ライセンス

Apache-2.0
