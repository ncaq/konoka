/**
 * レビューサマリー本文の末尾に付与する`<details>`折りたたみメタデータの組み立て。
 * フッターの整形は LLM ではなくNode.js側で行います。
 * 入力スキーマの`metadata`で渡される値と、
 * プロセス側で取得できる値(プラグインバージョン、Claude Codeのバージョン、実行環境など)を合わせて、
 * mustacheテンプレートでレンダリングします。
 * 取得に失敗した値は行ごと消さず`unknown`として表示し、
 * 異変として目につきやすいようにしています。
 *
 * 各項目には辿れる先があるならリンクを貼ります。
 * リンクURLはメタデータそのものではなく表示の都合で導出する値なので、
 * `MetadataSchema`には含めずレンダリング時のビューにだけ足します。
 *
 * 各値の正規化(SHA形式の判定、SemVer形式の判定、空文字フォールバックなど)は、
 * 個別のヘルパー関数ではなく`Schema.decodeTo`による変換でスキーマ自体に組み込んでいます。
 * 不正値や未指定は`decodeUnknownSync`を通すだけで自動的に`"unknown"`に正規化されます。
 */

import process from "node:process";
import { Effect, Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import mustache from "mustache";
import pluginManifest from "../.claude-plugin/plugin.json" with { type: "json" };
import { commandString } from "./command";
import { getGitHubHostname } from "./github-host";
import internalErrorsSectionTemplate from "./internal-errors-section.mustache?raw";
import { wrapBareUrls } from "./markdown-autolink";
import reviewMetadataFooterTemplate from "./review-metadata-footer.mustache?raw";
import reviewMetadataLinkTemplate from "./review-metadata-link.mustache?raw";
import {
  type ClaudeSecurityRunSchema,
  ExecutionSchema,
  NonEmptyStringOrUnknownSchema,
  pickNonBlank,
  PrNumberSchema,
  ReviewSubmissionSchema,
  SemVerOrUnknownSchema,
  SemVerSchema,
  ShaOrUnknownSchema,
  ShaSchema,
} from "./review-schema";

/**
 * レビューフッターのメタデータスキーマ。
 * レンダリング(投稿時)とパース復元(再レビュー時)の両方で同じ型を往復させます。
 * `commit`/`pr`/`kyoseiVersion`は`unknown`フォールバックを設けません。
 * これらが欠落しているフッターは復元失敗扱い(=通常レビューにフォールバック)とします。
 *
 * `mergeBase`は、レビューした差分の起点になった、PRのbaseとのマージベースのコミットです。
 * headが同じでも差分の起点が変われば差分は変わるので、次回のレビューで照合します。
 * 取得できなかった場合と、記録するようになる前に投稿されたフッターでは`unknown`になり、
 * 次回のレビューでは判定を引き継ぎません。
 */
export const MetadataSchema = Schema.Struct({
  commit: ShaSchema,
  mergeBase: ShaOrUnknownSchema,
  pr: PrNumberSchema,
  kyoseiVersion: SemVerSchema,
  kyoseiActionVersion: SemVerOrUnknownSchema,
  claudeCodeVersion: SemVerOrUnknownSchema,
  model: NonEmptyStringOrUnknownSchema,
  execution: ExecutionSchema,
  runUrl: Schema.optionalKey(Schema.URLFromString),
});

/**
 * `claude --version` の出力からバージョン文字列を抽出します。
 * 取得に失敗した場合や出力が想定と異なる場合は警告ログを出して`Option.none`を返します。
 * 戻り値は`MetadataSchema`に渡され、SemVer形式でなければ`"unknown"`に正規化されます。
 */
function detectClaudeCodeVersion(): Effect.Effect<
  Option.Option<string>,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return commandString("claude", ["--version"]).pipe(
    Effect.matchEffect({
      onFailure: (err) =>
        Effect.logWarning(`failed to detect Claude Code version: ${err.message}`).pipe(
          Effect.as(Option.none<string>()),
        ),
      onSuccess: (stdout) =>
        Effect.gen(function* () {
          // `claude --version` の出力は `2.1.114 (Claude Code)\n` のような形式。
          // 先頭の空白区切りトークンがバージョン文字列。
          const versionToken = Option.fromNullishOr(pickNonBlank(stdout.split(/\s+/)[0]));
          if (Option.isNone(versionToken)) {
            yield* Effect.logWarning(`empty 'claude --version' output: ${stdout.trim()}`);
          }
          return versionToken;
        }),
    }),
  );
}

/** 環境変数から実行環境(GitHub Actions / Claude Code CLI / unknown)を取得します。 */
function lookupExecution(): typeof ExecutionSchema.Type {
  if (process.env["GITHUB_ACTIONS"] === "true") {
    return "GitHub Actions";
  }
  if (process.env["CLAUDECODE"] === "1") {
    return "Claude Code CLI";
  }
  return "unknown";
}

/**
 * GitHub Actions環境変数からRun URLの文字列を組み立てます。
 * リポジトリと実行IDのどちらかが欠けていれば`Option.none`を返します。
 * ホストは`lookupServerUrl`が解決したものを使い、
 * リンクのホストと同じ正規化を通します。
 */
function lookupRunUrlString(serverUrl: string): Option.Option<string> {
  return Option.all({
    repository: Option.fromNullishOr(pickNonBlank(process.env["GITHUB_REPOSITORY"])),
    runId: Option.fromNullishOr(pickNonBlank(process.env["GITHUB_RUN_ID"])),
  }).pipe(
    Option.map(({ repository, runId }) => `${serverUrl}/${repository}/actions/runs/${runId}`),
  );
}

/** kyosei-actionの配布元。リリースページのリンク先に使います。 */
const kyoseiActionRepositoryUrl = "https://github.com/ncaq/kyosei-action";

/** Claude Codeの配布元。リリースページのリンク先に使います。 */
const claudeCodeRepositoryUrl = "https://github.com/anthropics/claude-code";

/** URL文字列をパースします。形式が不正な場合は`Option.none`を返し、その項目はリンクなしで表示させます。 */
const parseUrl = Option.liftThrowable((raw: string) => new URL(raw));

/**
 * GitHubのwebのベースURLを決定します。
 * ホスト名の解決はAPIクライアントと同じ`getGitHubHostname`に委ねるため、
 * GitHub Enterprise Serverで`GH_HOST`しか設定されていないような環境でも、
 * レビューの投稿先とリンク先が食い違いません。
 * 解決したホスト名だけを採用して`https`を明示的に組み立てるので、
 * 環境変数に入っていた末尾スラッシュや`https`以外のスキームは持ち込まれません。
 * 環境変数が壊れていてホストを解決できない場合は、
 * 警告ログを残して公開GitHubへフォールバックします。
 */
function lookupServerUrl(): Effect.Effect<string> {
  return getGitHubHostname().pipe(
    Effect.map((hostname) => `https://${hostname}`),
    Effect.catch((error) =>
      Effect.logWarning(`failed to resolve GitHub hostname from ${error.name}`).pipe(
        Effect.as("https://github.com"),
      ),
    ),
  );
}

/**
 * SemVerのバージョンからGitHubリリースページのURLを組み立てます。
 * リリースタグは`v`プレフィックス付きの規約に従います。
 * バージョンを取得できず`unknown`になっている場合はリンク先が定まらないため`Option.none`を返します。
 */
function buildReleaseTagUrl(
  repositoryUrl: string,
  version: typeof SemVerOrUnknownSchema.Type,
): Option.Option<URL> {
  return version === "unknown"
    ? Option.none()
    : parseUrl(`${repositoryUrl}/releases/tag/v${version}`);
}

/**
 * URLのパスセグメントとしてエスケープします。
 * `encodeURIComponent`は`!'()*~`をエスケープせずに残すため、
 * それらを含む`owner`や`repo`はMarkdownリンクを途中で閉じさせてしまいます。
 * 残る記号もパーセントエンコードして、リンクの構造を壊せないようにします。
 */
function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*~]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Markdownリンクとして埋め込めない文字。
 * 空白と制御文字、リンクの構造に使う記号を対象にします。
 */
// eslint-disable-next-line no-control-regex
const unsafeLinkPattern = /[\s()<>[\]\\\u0000-\u001f]/;

/**
 * テンプレートへ渡すためにURLを文字列化します。
 * URLが無い項目はリンクなしとして`undefined`のままにします。
 *
 * 自分で組み立てた部分は`encodePathSegment`で防御していますが、
 * ホスト名は環境変数由来で任意の記号を含み得ます。
 * `https`以外のスキームや、
 * Markdownリンクの構造を壊す記号や空白が残っている場合は、
 * 壊れたリンクを出すよりプレーン表示に落とす方が安全なので`undefined`を返します。
 */
function toSafeLinkUrl(url: Option.Option<URL>): string | undefined {
  return Option.getOrUndefined(
    url.pipe(
      Option.map((value) => value.toString()),
      Option.filter((value) => value.startsWith("https://") && !unsafeLinkPattern.test(value)),
    ),
  );
}

/**
 * フッターに表示する1項目分の値。
 * `url`があればMarkdownリンクとして、無ければプレーンテキストとしてレンダリングされます。
 *
 * テンプレートへは`commitLink`のようにリンク用と分かるキーで渡します。
 * `commit`のような元の値のキーを上書きしてしまうと、
 * テンプレート側でスカラーとして参照した時に`[object Object]`が出力され、
 * mustacheは何も警告してくれないためです。
 */
interface LinkedValue {
  readonly text: string;
  readonly url: string | undefined;
}

/**
 * フッターの各項目に対応するリンク付きの値を組み立てます。
 * コミットとマージベースとPRはレビュー対象リポジトリを指し、
 * kyosei-actionとClaude Codeはそのバージョンのリリースページを指します。
 * `owner`と`repo`はURLに現れるため、`encodePathSegment`でエスケープしてから組み立てます。
 *
 * kyoseiバージョンとモデルにリンクを貼らないのは意図的です。
 * kyoseiのプラグインバージョンに対応するGitタグはkonokaには存在せず(タグはマーケットプレイスバージョン)、
 * モデル名にもバージョン固有の公式ページが存在しないため、
 * バージョンと一致しないリンクを貼るよりリンクなしの方が正確です。
 */
function buildLinkedValues(
  submission: typeof ReviewSubmissionSchema.Type,
  view: typeof MetadataSchema.Type,
  serverUrl: string,
): Record<
  "commitLink" | "mergeBaseLink" | "prLink" | "kyoseiActionLink" | "claudeCodeLink",
  LinkedValue
> {
  const owner = encodePathSegment(submission.owner);
  const repo = encodePathSegment(submission.repo);
  const repositoryUrl = `${serverUrl}/${owner}/${repo}`;
  return {
    commitLink: {
      text: view.commit,
      url: toSafeLinkUrl(parseUrl(`${repositoryUrl}/commit/${view.commit}`)),
    },
    mergeBaseLink: {
      text: view.mergeBase,
      url:
        view.mergeBase === "unknown"
          ? undefined
          : toSafeLinkUrl(parseUrl(`${repositoryUrl}/commit/${view.mergeBase}`)),
    },
    prLink: {
      text: `#${view.pr}`,
      url: toSafeLinkUrl(parseUrl(`${repositoryUrl}/pull/${view.pr}`)),
    },
    kyoseiActionLink: {
      text: view.kyoseiActionVersion,
      url: toSafeLinkUrl(buildReleaseTagUrl(kyoseiActionRepositoryUrl, view.kyoseiActionVersion)),
    },
    claudeCodeLink: {
      text: view.claudeCodeVersion,
      url: toSafeLinkUrl(buildReleaseTagUrl(claudeCodeRepositoryUrl, view.claudeCodeVersion)),
    },
  };
}

/**
 * フッターレンダリング用のビューを構築します。
 * 各フィールドの正規化(SHA形式の判定、空文字の扱い、SemVer判定など)は`MetadataSchema`が担うため、
 * ここではrawな値をそのまま渡します。
 */
export function buildFooterView(
  submission: typeof ReviewSubmissionSchema.Type,
  serverUrl: string,
): Effect.Effect<typeof MetadataSchema.Type, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const claudeCodeVersion = yield* detectClaudeCodeVersion();
    const runUrl = lookupRunUrlString(serverUrl);
    // 不正値は`MetadataSchema`が`"unknown"`に正規化するため、
    // デコード失敗はプログラムの欠陥として扱い、`orDie`で欠陥に変換します。
    return yield* Effect.orDie(
      Schema.decodeUnknownEffect(MetadataSchema)({
        commit: submission.headCommitId,
        mergeBase: submission.mergeBaseCommitId,
        pr: submission.prNumber,
        kyoseiVersion: pluginManifest.version,
        kyoseiActionVersion: process.env["KYOSEI_ACTION_VERSION"],
        claudeCodeVersion: Option.getOrUndefined(claudeCodeVersion),
        model: submission.metadata?.model,
        execution: lookupExecution(),
        ...(Option.isSome(runUrl) ? { runUrl: runUrl.value } : {}),
      }),
    );
  });
}

/**
 * Claude Securityでスキャンした場合に、フッターの1行に表示する値を組み立てます。
 * スキャンしなかった場合は行ごと出さないので`undefined`を返します。
 *
 * この行はスキャンにかかった利用量を人間が辿るためのもので、
 * 前回のレビューを復元する時には読み戻さないため、`MetadataSchema`には含めません。
 */
function describeClaudeSecurityRun(
  run: typeof ClaudeSecurityRunSchema.Type | undefined,
): { readonly text: string } | undefined {
  if (run == null) {
    return undefined;
  }
  const details = [
    `effort: ${run.effort}`,
    ...(run.durationSeconds == null ? [] : [`duration: ${run.durationSeconds}s`]),
    ...(run.agentTokens == null ? [] : [`agent tokens: ${run.agentTokens}`]),
  ] as const;
  return { text: `${run.version ?? "unknown"} (${details.join(", ")})` } as const;
}

/**
 * 内部エラーセクションをレンダリングします。
 * `internalErrors`が未指定または空配列の場合は空文字を返し、
 * 呼び出し側で結合時にスキップできるようにします。
 * `body`はMarkdownとしてそのまま埋め込みます。
 * コードブロックで囲むかどうかなどの整形判断は呼び出し側のLLMに委ねます。
 */
function renderInternalErrorsSection(submission: typeof ReviewSubmissionSchema.Type): string {
  const errors = submission.internalErrors;
  if (errors == null || errors.length === 0) {
    return "";
  }
  return mustache.render(internalErrorsSectionTemplate, { errors });
}

/**
 * レビュー本文に追記要素(内部エラーセクション、メタデータフッター)を付与した文字列を返します。
 * テンプレートエンジンにはmustacheを使い、文字列連結による組み立てやインジェクションの余地を避けています。
 * 内部エラーセクションは`internalErrors`が空のときは出力されず、
 * フッターは常時末尾に折りたたみで付与されます。
 */
export function buildReviewBody(
  submission: typeof ReviewSubmissionSchema.Type,
): Effect.Effect<string, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const serverUrl = yield* lookupServerUrl();
    const view = yield* buildFooterView(submission, serverUrl);
    const renderInput = {
      ...view,
      runUrl: view.runUrl?.toString(),
      ...buildLinkedValues(submission, view, serverUrl),
      claudeSecurity: describeClaudeSecurityRun(submission.metadata?.claudeSecurity),
    };
    // 部分テンプレートは末尾の改行を落として、行の途中に差し込んでも改行が入らないようにします。
    const footer = mustache.render(reviewMetadataFooterTemplate, renderInput, {
      link: reviewMetadataLinkTemplate.trimEnd(),
    });
    const internalErrorsSection = renderInternalErrorsSection(submission);
    // サマリー本文の裸のURLは、GitHubの自動リンクが範囲を取り違えないよう`<URL>`で囲みます。
    return [wrapBareUrls(submission.body), internalErrorsSection, footer]
      .filter((section) => section.length > 0)
      .join("\n");
  });
}
