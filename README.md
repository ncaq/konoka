# Konoka

LLM向けのプロンプトなどを管理するためのリポジトリです。

Claude Codeプラグインマーケットプレイスとして配布しています。

## Install

Claude Codeで以下を実行します。

```text
/plugin marketplace add ncaq/konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "extraKnownMarketplaces": {
    "konoka": {
      "source": {
        "source": "github",
        "repo": "ncaq/konoka"
      }
    }
  }
}
```

### Nix flake

ビルド済みのプラグインをNix flakeのパッケージとしても提供しています。

一部のプラグインはTypeScriptやRust製のヘルパーを初回実行時にビルドしますが、
nix storeは読み込み専用のためランタイムビルドが出来ません。
flakeのパッケージはビルド生成物(`dist/`や`target/release/`)を同梱しているため、
そのまま利用できます。

`packages.<system>.default`はマーケットプレイス全体のパッケージです。

各プラグイン単体も`packages.<system>.<プラグイン名>`として提供しています。

### home-managerモジュール

`homeModules.default`をimportすると、
ビルド済みプラグイン一式をClaude CodeやOpenCodeへ簡単に接続できます。

```nix
{
  imports = [ inputs.konoka.homeModules.default ];

  konoka = {
    claude-code.enable = true;
    opencode.enable = true;
  };
}
```

- `konoka.claude-code.enable`は全プラグインを`programs.claude-code.settings`の`env`の`CLAUDE_CODE_PLUGIN_DIRS`へ並べます。
  同じ名前のプラグインをマーケットプレイスからインストールしていても、ビルド済みのプラグインが優先されます
- `konoka.opencode.enable`は各プラグインのスキルをフラットに展開して`programs.opencode.skills`へ追加し、
  スキルの埋め込みコマンドを呼び出せるようにプラグインの`bin/`を`programs.opencode.extraPackages`へ追加します

OpenCodeへ接続されるのはスキルのみです。
hooks・commands・agents・MCPサーバは連携されないため、
hookのみで構成されるプラグイン(rm-to-trashなど)はOpenCodeでは機能しません。

`programs.claude-code`や`programs.opencode`自体の有効化や設定は、
通常通りhome-manager側で行ってください。

#### `settings.json`の管理

`konoka.claude-code.enable`を有効にすると、
`programs.claude-code.settings`に値が入るので、
`~/.claude/settings.json`がhome-managerの管理下に入ります。
`programs.claude-code.settings`を既に使っている場合は、何も変わりません。

`settings.json`を手で書いたり`/config`で書き換えたりしている場合は、
home-managerの切り替えが既存のファイルとの衝突で止まります。
`home-manager switch -b backup`や`home-manager.backupFileExtension`などで退避を設定している場合は、
切り替えは止まらずに、既存の`settings.json`が退避されます。
退避された`settings.json`にだけ書いてある`permissions`や`hooks`は、効かなくなります。
以下のどちらかで対処してください。

- 既存の設定を`programs.claude-code.settings`へ移して、
  元の`~/.claude/settings.json`を消すか退避します。
  設定を全て移しても、生成される`settings.json`は元のファイルと同じ内容にはならないので、
  元のファイルを残したままでは衝突します。
  `settings.json`は読み取り専用になり、Claude Codeからは書き換えられなくなります。
  移した値は`/nix/store`に書き出されて他のユーザからも読めるので、秘密情報は移さないでください。
- `programs.claude-code.mutableSettings = true`にします。
  宣言した値が、切り替えのたびに既存の`settings.json`へマージされます。
  宣言をやめた値はファイルに残るので、
  `konoka.claude-code.enable`を無効にした後は、
  `settings.json`から`CLAUDE_CODE_PLUGIN_DIRS`を手で消してください。

#### 一部のプラグインを無効にする

`konoka.claude-code.enable`は全プラグインをまとめて読み込ませます。
一部を外すには、`enabledPlugins`で`<プラグイン名>@inline`を`false`にします。

```nix
{
  programs.claude-code.settings.enabledPlugins."rm-to-trash@inline" = false;
}
```

`<プラグイン名>@skills-dir`や`<プラグイン名>@konoka`という指定は、
このモジュールが読み込ませるプラグインには効きません。

同じ名前のプラグインをマーケットプレイスからもインストールしている場合は、
`<プラグイン名>@inline`を`false`にすると、代わりにマーケットプレイス版が読み込まれます。
プラグインそのものを無効にするには、`<プラグイン名>@konoka`も`false`にしてください。

```nix
{
  programs.claude-code.settings.enabledPlugins = {
    "commit@inline" = false;
    "commit@konoka" = false;
  };
}
```

マーケットプレイス版がプロジェクトスコープでインストールされている場合は、
この指定では`<プラグイン名>@konoka`を無効にできません。
プロジェクトの`.claude/settings.json`が`<プラグイン名>@konoka`を有効にしていて、
ユーザ設定である`programs.claude-code.settings`より優先されるためです。
そのプロジェクトの`.claude/settings.local.json`の`enabledPlugins`で、
`<プラグイン名>@konoka`を`false`にしてください。

他のプラグインから依存されているプラグインを無効にすると、依存している側のプラグインも無効になります。
例えば`nix-tasuke`を無効にすると、
`nix-tasuke`に依存する`research`と、`research`に依存する`kyosei`も無効になります。

#### 自分のプラグインを足す

konoka以外のプラグインは、`programs.claude-code.plugins`で足してください。
このモジュールと併用できます。

`programs.claude-code.settings.env.CLAUDE_CODE_PLUGIN_DIRS`を自分でも定義すると、
このモジュールの定義と衝突して評価がエラーになります。
`lib.mkForce`で上書きすると、konokaのプラグインが全て外れます。

## Development

### Setup

```console
direnv allow
```

### Format

```console
nix fmt
```

### Check

```console
nix-fast-build
```
