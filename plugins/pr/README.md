# pr

現在のブランチからAIがGitHub pull requestのタイトルと本文を生成するClaude Codeプラグインです。
`manual`確認モードではユーザが確認してから作成し、
`auto`確認モードでは確認を省略してそのまま作成します。

以下のリポジトリ固有のファイルを実行時に読み込んでスタイルに反映します。

- `CONTRIBUTING.md`
- `pull_request_template.md`

## インストール

このプラグインをインストールする前に、
[ncaq/konoka](../../README.md)マーケットプレイスをClaude Codeに追加してください。

Claude Codeで以下を実行します。

```text
/plugin install pr@konoka
```

または`.claude/settings.json`に追加します。

```json
{
  "enabledPlugins": {
    "pr@konoka": true
  }
}
```

## 要件

- `Node.js >= 24.0.0`
- npm。Node.jsに同梱されているはずです。
- [commitプラグイン](../commit/README.md)。
  タイトルと本文の検査に`run-commit-msg-hook`を、
  表示に`show-editmsg`を使うため、
  プラグインの依存関係として指定しています。
- [GitHub CLI(`gh`)](https://cli.github.com/) (`gh repo view`、`gh label list`で使用)
- GitHubの認証情報 (PR作成、アサイン、ラベル設定で利用)。
  詳しくは[GitHubの認証](#githubの認証)を参照してください。
- 認証済みのGitHub MCPサーバ (過去のPRの参照、アサインするユーザの取得で利用)
- リモートにブランチをpushできるgit設定

## セットアップ

このプラグインは一時ファイルを`$XDG_RUNTIME_DIR/coding-agent-work/pr/`配下に、
サブディレクトリを作成して保存します。
Claude Codeの自動承認ディレクトリに追加することを推奨します。

### 環境変数の確認

```bash
echo $XDG_RUNTIME_DIR
```

典型的なデフォルト値:

| ディストリビューション                     | パス                           |
| ------------------------------------------ | ------------------------------ |
| systemd搭載Linux (NixOS, Ubuntu, Fedora等) | `/run/user/<uid>`              |
| macOS                                      | 未設定(`/tmp`にフォールバック) |

### 自動承認ディレクトリの追加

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

`$XDG_RUNTIME_DIR`が未設定の環境では`/tmp`にフォールバックします。

`/tmp`のように他のユーザと共有するディレクトリの下でも安全に使えるように、
`coding-agent-work`とその下の`pr`が、
自分の所有する実ディレクトリで他のユーザから書き込めないことを検証します。
検証に失敗した場合は、他のユーザに先回りで作成された恐れがあるので、
何も書き込まずにエラーで終了します。

### GitHubの認証

PRの作成と、アサインとラベルの設定は、
[octokit.js](https://github.com/octokit/octokit.js)でGitHub APIを直接呼び出して行います。
GitHub MCPサーバに書き込みの権限を与える必要はありません。

トークンは以下の環境変数から探し、
どれも設定されていなければ`gh auth token`でGitHub CLIから取得します。
GitHub CLIにログインしていれば設定は不要です。

- `GH_ENTERPRISE_TOKEN`
- `GH_TOKEN`
- `GITHUB_API_TOKEN`
- `GITHUB_ENTERPRISE_TOKEN`
- `GITHUB_PAT`
- `GITHUB_PERSONAL_ACCESS_TOKEN`
- `GITHUB_TOKEN`
- `INPUT_GITHUB_TOKEN`

github.com以外のGitHubを使う場合は、
`GITHUB_API_URL`、`GITHUB_SERVER_URL`、`GH_HOST`のいずれかで接続先を指定してください。

### コンパイルキャッシュ

起動を速くするために、
Node.jsのコンパイルキャッシュを`/tmp/konoka-<uid>/node-compile-cache/`に保存します。
設定は不要です。
消しても次の起動で作り直されるので、
使われなくなった古いキャッシュの掃除はsystemd-tmpfilesのような仕組みに任せられます。

`/tmp`は他のユーザと共有するので、
`/tmp/konoka-<uid>`が自分の所有する実ディレクトリである場合だけ使います。
そうでない場合はキャッシュを使わずに起動します。

置き場を変えたい場合は環境変数`NODE_COMPILE_CACHE`を、
無効にしたい場合は`NODE_DISABLE_COMPILE_CACHE=1`を設定してください。

## 使い方

Claude Codeで`/pr`スキルを呼び出してください。

スキルは以下のフローで動作します。

1. PR先のリポジトリを指すremoteからbaseブランチをfetchし、
   必要に応じて現在のブランチをrebaseします。
   ローカルのbaseブランチには触らないため、
   ローカルにbaseブランチが無いforkからの作業や、
   baseブランチを別のworktreeでcheckoutしている場合でも動きます。
2. 現在のブランチを`origin`へpushします。
   PR作成前なのでrebase後はforce-with-leaseで安全に上書きできます。
3. リポジトリの`CONTRIBUTING.md`と`pull_request_template.md`を読み込み、
   過去のmerged PRも参考にしてタイトルと本文を生成します。
4. 生成したタイトルと本文を`commit-msg`フックで検査します。
   `git commit`が起動するのと同じフックを同じ方法で起動するため、
   グローバル設定の`core.hooksPath`のフックも、
   作業中のリポジトリのフックも対象になります。
   PRのタイトルはコミットメッセージと同じくConventional Commits準拠なので、
   commitlintなどをフックとして設定していればその指摘を受け取って修正できます。
   フックを設定していない場合は何も検査せずに次へ進みます。
   リポジトリに固有のスタイルとフックの検査がぶつかる場合は、
   リポジトリに固有のスタイルを優先します。
   pull requestテンプレートや過去のmerged PRなどからはっきり読み取れる部分への指摘は直さず、
   無視した指摘を作成の前に提示します。
5. ユーザが内容を確認します。
   タイトルと本文の全文はコマンドの出力として表示し、
   確認の質問にはタイトルと本文の要約を含めます。
   必要なら`$EDITOR`で本文を編集できます。
6. PRを作成し、自分自身をアサインして適切なラベルを付与します。
   `origin`のownerがPR先のリポジトリのownerと異なるforkからのPRでは、
   `head`を`<owner>:<branch>`の形にして作成します。

このスキルは新規作成のみを扱います。
既存PRの更新は対象外です。

### 引数

`/pr`は引数に確認モードとbaseブランチを順不同で取ります。
どちらも省略できます。

```text
/pr [manual|auto] [base]
```

`manual`か`auto`に完全一致する引数が確認モードで、
それ以外の引数がbaseブランチです。

### baseブランチ引数

baseブランチを省略するとリポジトリのデフォルトブランチがbaseになります。
デフォルトブランチ以外に向けたPRを作る場合はbaseブランチを指定してください。

```text
/pr staging
/pr auto release-26.05
/pr haskell-updates manual
```

PR先のリポジトリは`gh repo view`が解決するリポジトリです。
forkから上流へPRを出す場合は、
上流のリポジトリを`upstream`などの名前でremoteに登録しておいてください。
baseブランチはそのremoteから取得します。

`manual`や`auto`という名前のブランチはbaseブランチとして指定できません。

### 確認モード引数

確認モードは以下のどちらかです。

| 確認モード | 挙動                                             |
| ---------- | ------------------------------------------------ |
| `manual`   | タイトルと本文の確認を取ってから作成します。     |
| `auto`     | 確認を省略し、内容を提示してそのまま作成します。 |

確認モードを省略すると、
PRに含まれるコミットが1つだけで、
リポジトリにpull requestテンプレートが無ければ`auto`、
それ以外なら`manual`になります。
コミットが1つだけでテンプレートが無い場合は、
コミットメッセージをそのままPRのタイトルと本文に流用するため、
コミット時に確認した内容を改めて確認する必要がないからです。
テンプレートがある場合は、コミットが1つだけでもテンプレートを埋めて本文を書くので、
確認を取ります。
`auto`になる場合でも確認したいときは`manual`を明示してください。

```text
/pr
/pr manual
/pr auto
```

`auto`は人間の確認を挟まないため、
PRの内容を既に把握している場合や、
連続して機械的にPRを作る場合に使います。

`auto`でもタイトルと本文の生成と`commit-msg`フックによる検査は行います。
直すべき指摘を直しきれなかった場合は作成せずに指摘を報告します。
リポジトリに固有のスタイルとぶつかる指摘だけが残った場合は、そのまま作成します。

確認は取りませんが、
タイトルと本文自体は`manual`と同じく作成の直前に提示します。
作成後の報告で初めて知るより、
どのモードでも同じ位置に内容が流れるほうが読みやすいためです。

### タイトルと本文の表示

タイトルと本文の全文は、どちらの確認モードでも、コマンドの出力として表示します。
`manual`の確認の質問には、全文ではなく、タイトルと本文の要約を含めます。
理由は[commitプラグイン](../commit/README.md)のコミットメッセージの表示と同じです。

### pr-styleスキル

`/pr`スキルとは別に、
pr-styleスキルが自動的に提供されます。
このスキルはユーザが直接呼び出すものではなく、
`/pr`以外の方法でPRを作成する際にも、
スタイルガイドラインが適用されるようにするためのものです。

pr-styleスキルは以下を行います。

- リポジトリの`CONTRIBUTING.md`を読み込む
- リポジトリの`pull_request_template.md`を読み込む
- 過去のmerged PRからタイトルと本文の傾向を把握する
- アサインするユーザとラベルを決める

タイトルと本文の文章規則は、
[commitプラグイン](../commit/README.md)のcommit-styleスキルを呼び出して委譲します。
PRのタイトルと本文もコミットメッセージと同じ`commit-msg`フックで検査されるため、
規則の出所を1つにまとめています。

## ライセンス

Apache-2.0
