---
name: github-script
description: When a `run` step in a GitHub Actions workflow grows into complex shell script, write the logic as an exported function in a TypeScript file under `.github/scripts/` and call it from `actions/github-script` with a dynamic import, so that it is type checked, linted, and can reuse the repository's TypeScript code. Use when writing or reviewing GitHub Actions workflow steps that decode data, poll, branch heavily, or otherwise outgrow a few shell commands.
user-invocable: false
---

# 複雑な処理はgithub-scriptからTypeScriptのファイルを呼ぶ

GitHub Actionsのワークフローで`run`のシェルスクリプトが複雑になる時は、
処理をTypeScriptのファイルに書いて、
`actions/github-script`から呼んでください。

シェルスクリプトは構造を持つデータやエラーの扱いが苦手で、
複雑になるほど読みにくく壊れやすくなります。
TypeScriptのファイルにすれば、
リポジトリの他のコードと同じ型検査とlintを掛けられます。
リポジトリにTypeScriptで書いた関数があれば再利用できるので、
同じ処理をシェルスクリプトで書き直さずに済みます。

## 複雑とみなす目安

どの程度から複雑とみなすかの境目は決まっていません。
以下は目安です。

- JWTのペイロードのデコードのように、データを何段階も変換してから読む。
- ファイルが書き直されるまでのポーリングのように、待ち合わせや繰り返しがある。
- 分岐が多い、またはエラーの扱いを細かく書き分ける。
- リポジトリにTypeScriptで書いた同じ処理が既にある。

コマンドを数個並べるだけの手順や、
外部のコマンドを呼ぶことが本体の手順は、
`run`のままで構いません。

## 書き方

処理は`.github/scripts/`のTypeScriptのファイルに、
exportした関数として書きます。

```typescript
// .github/scripts/check-netrc.ts
export async function checkNetrc(serverUrl: URL): Promise<void> {
  // ...
}
```

ワークフローの`script`では、
そのファイルを読み込んで関数を呼ぶだけにします。

```yaml
steps:
  - uses: actions/checkout@<コミットハッシュ>
    with:
      persist-credentials: false
  - name: Check netrc
    uses: actions/github-script@<コミットハッシュ>
    with:
      script: |
        const { checkNetrc } = await import(`${process.env.GITHUB_WORKSPACE}/.github/scripts/check-netrc.ts`);
        await checkNetrc(new URL("https://example.com"));
```

- `script`は非同期関数の本体として実行されるので、静的な`import`は書けません。
  `GITHUB_WORKSPACE`からの絶対パスを動的な`import()`で読み込みます。
- ファイルを読むので、先に`actions/checkout`が要ります。
- `script`の中で使える`github`や`context`や`core`は、読み込んだファイルからは見えません。
  関数で使う時は引数として渡します。
- 関数が例外を投げるとステップが失敗します。
  ステップを失敗させる時は、例外を投げれば十分です。
- npmのパッケージをimportするファイルを読み込む時は、
  先に`npm ci`などで依存関係を入れておきます。

github-scriptはランナーのNode.jsで動くので、
`.ts`のファイルも型を取り除いてそのまま読み込めます。
ビルドの手順は要りません。
importのパスに`.ts`の拡張子を書く、
型を取り除くだけで動く構文に限るなど、
Node.jsで直接実行するTypeScriptの制約はそのまま当てはまります。

## `tsconfig.json`の`include`

TypeScriptの`include`の既定の`**/*`は、ドットで始まるディレクトリを含みません。
`.github/scripts`を明示して、型検査の対象に入れてください。
型情報を使うlintも、`tsconfig.json`の対象のファイルにしか効きません。

```jsonc
{
  // 既定の`**/*`はドットで始まるディレクトリを含まないので、
  // ワークフローから呼び出すスクリプトを置く`.github/scripts`を明示します。
  "include": ["**/*", ".github/scripts/**/*"],
}
```
