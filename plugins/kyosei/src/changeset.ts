/**
 * 変更セットの取得を行うモジュール。
 * GitHub出力ではOctokit経由でGitHub APIから取得し、
 * ローカル出力ではcontextに解決済みのブランチ情報を使って
 * gitコマンドで取得します。
 * 差分とコミットログは片方だけ失敗することがあるので、別々に取得します。
 *
 * GitHub出力では、最初にPRのbaseとheadのコミットを確定させ、差分をそのコミットを指定して取得します。
 * PRを指定して取得する差分は取得した時点のPRの内容なので、
 * 取得している間にforce pushされると、レビューした差分と投稿先のコミットが食い違うためです。
 */

import { Data, Effect } from "effect";
import type { UnknownError } from "effect/Cause";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process";
import type { Octokit } from "octokit";
import { commandString } from "./command";
import type { GitHubOutputContext, LocalOutputContext, PrIdentifier } from "./context-type";
import { describeError } from "./error-description";
import { getPrFileDiff, type PrFileDiff } from "./pr-file-diff";

/** mediaType diff指定に対して文字列以外のレスポンスが返ってきた場合の失敗。 */
class UnexpectedDiffResponseType extends Data.TaggedError("UnexpectedDiffResponseType") {
  override get message(): string {
    return "unexpected response type for diff";
  }
}

/** レビュー対象のコミットログ。 */
export interface CommitLog {
  readonly log: string;
}

/**
 * ある時点でのPRのbaseとheadのコミット。
 * 差分とレビューの投稿先を同じコミットに固定するために使います。
 */
export interface PrRevision {
  readonly baseSha: string;
  readonly headSha: string;
}

/** レビュー情報を取得している間にPRが更新された場合の失敗。 */
export class PrUpdatedDuringCollection extends Data.TaggedError("PrUpdatedDuringCollection")<{
  readonly expected: PrRevision;
  readonly actual?: PrRevision;
}> {
  override get message(): string {
    return (
      [
        "the pull request was updated while collecting the review information",
        `expected: base ${this.expected.baseSha}, head ${this.expected.headSha}`,
        ...(this.actual == null
          ? ([] as const)
          : ([`actual: base ${this.actual.baseSha}, head ${this.actual.headSha}`] as const)),
      ] as const
    ).join("\n");
  }
}

/** `pulls.listCommits`が一覧を返すコミットの上限。 */
const maxListedCommits = 250 as const;

/**
 * ローカル出力で差分の起点を決めるベースブランチの参照。
 * 差分はHEADと、HEADとこの参照の共通の祖先との間で取ります。
 */
export function localBaseRef(context: LocalOutputContext): string {
  return context.remoteName != null
    ? `${context.remoteName}/${context.baseBranch}`
    : context.baseBranch;
}

/** ローカル出力でdiffとlogに渡すコミットの範囲。 */
function localRange(context: LocalOutputContext): string {
  return `${localBaseRef(context)}...HEAD`;
}

/** diff形式でもファイルごとのpatchからも差分を取得できなかった場合の失敗。 */
export class PrDiffUnavailable extends Data.TaggedError("PrDiffUnavailable")<{
  readonly diffFormatError: unknown;
  readonly fileDiffError: unknown;
}> {
  override get message(): string {
    return (
      [
        "failed to get the PR diff both in diff format and from per-file patches",
        `diff format: ${describeError(this.diffFormatError)}`,
        `per-file patches: ${describeError(this.fileDiffError)}`,
      ] as const
    ).join("\n");
  }
}

/** レビュー対象の差分。 */
export interface Diff {
  readonly text: string;
  /** 差分の一部が欠けている場合の、欠けている内容の説明。 */
  readonly missing?: string;
}

/** 差分を得られなかったファイルを説明に列挙する上限。説明はレビューの本文に載るので長くしすぎません。 */
const maxListedMissingPaths = 50 as const;

/** 一覧の件数の上限に達した場合の説明。 */
const truncatedDescription =
  "GitHub APIが一覧を返すファイルの件数の上限に達したので、" +
  "それより後ろのファイルは含まれていない可能性があります。";

/**
 * 説明に載せるファイルのパスを、1行のJSON文字列にします。
 * パスはPRの作成者が自由に決められ、説明はレビュー本文のコードブロックに入ります。
 * 改行やバッククォートでコードブロックから抜け出せないように、
 * `JSON.stringify`で改行や制御文字をエスケープし、バッククォートも`\u0060`の6文字にします。
 */
function quoteListedPath(path: string): string {
  return JSON.stringify(path).replaceAll("`", "\\u0060");
}

/** 差分を得られなかったファイルの説明。ファイルが無ければ説明もありません。 */
function describeMissingPaths(missingPaths: readonly string[]): readonly string[] {
  if (missingPaths.length === 0) {
    return [] as const;
  }
  const listed = missingPaths
    .slice(0, maxListedMissingPaths)
    .map((path) => `- ${quoteListedPath(path)}`);
  const rest = missingPaths.length - listed.length;
  return [
    (
      [
        `以下の${missingPaths.length}件のファイルは、GitHub APIが差分を返さなかったので含まれていません。`,
        "差分が大きすぎるファイルか、取得している間にPRが更新されて確かめられなかったファイルです。",
        "",
        ...listed,
        ...(rest > 0 ? ([`- 他${rest}件`] as const) : ([] as const)),
      ] as const
    ).join("\n"),
  ] as const;
}

/**
 * ファイルごとのpatchから組み立てた差分で、欠けている内容の説明を作ります。
 * 欠けているものが無ければ`undefined`です。
 */
function describeMissing(fileDiff: PrFileDiff, diffFormatError: unknown): string | undefined {
  const sections = [
    ...describeMissingPaths(fileDiff.missingPaths),
    ...(fileDiff.mayBeTruncated ? ([truncatedDescription] as const) : ([] as const)),
  ] as const;
  if (sections.length === 0) {
    return undefined;
  }
  return (
    [
      "diff形式の差分を取得できなかったので、ファイルごとの差分から組み立てました。",
      ...sections,
      `diff形式で取得した時の失敗:\n${describeError(diffFormatError)}`,
    ] as const
  ).join("\n\n");
}

/**
 * PRの現在のbaseとheadのコミットを取得します。
 * headのコミットはコミット一覧の末尾からは取りません。
 * 一覧は250件までしか返らないので、それより多いPRでは末尾がheadにならないためです。
 */
export function getPrRevision(
  octokit: Octokit,
  pr: PrIdentifier,
): Effect.Effect<PrRevision, UnknownError> {
  return Effect.tryPromise(() =>
    octokit.rest.pulls.get({
      owner: pr.owner,
      repo: pr.repo,
      pull_number: pr.prNumber,
    } as const),
  ).pipe(
    Effect.map(
      (response) =>
        ({
          baseSha: response.data.base.sha,
          headSha: response.data.head.sha,
        }) as const satisfies PrRevision,
    ),
  );
}

/**
 * `revision`のbaseとheadのマージベースのコミットを取得します。
 * 差分を取得する時と同じくbaseとheadを`...`で繋いで比較するので、差分の起点になるコミットです。
 * headが同じでも差分の起点が変われば差分は変わるので、レビューした差分を特定するために記録します。
 *
 * 比較APIの2ページ目を取得します。
 * ページで区切られるのはコミットの一覧だけで、変更されたファイルの一覧は1ページ目にだけ付きます。
 * 1ページ目には最大300件のファイルのpatchが入るので、マージベースしか使わないのに大きな応答になります。
 * マージベースはどのページにも入っていて、コミットの数を超えたページでも入っています。
 */
export function getPrMergeBase(
  octokit: Octokit,
  pr: PrIdentifier,
  revision: PrRevision,
): Effect.Effect<string, UnknownError> {
  return Effect.tryPromise(() =>
    octokit.rest.repos.compareCommitsWithBasehead({
      owner: pr.owner,
      repo: pr.repo,
      basehead: `${revision.baseSha}...${revision.headSha}`,
      page: 2,
      // コミットの一覧も使わないので最小限にします。
      per_page: 1,
    } as const),
  ).pipe(Effect.map((response) => response.data.merge_base_commit.sha));
}

/**
 * GitHub出力向けにPRの差分をdiff形式で取得します。
 * `revision`のコミットを指定して比較するので、取得している間にPRが更新されても内容は変わりません。
 * baseとheadを`...`で繋ぐ比較は、PRの差分と同じく共通の祖先からheadまでの差分になります。
 * 変更されたファイルが多すぎるPRなどでは、GitHub APIがdiff形式の取得を拒否して失敗します。
 */
function getPrDiffInDiffFormat(
  octokit: Octokit,
  context: GitHubOutputContext,
  revision: PrRevision,
): Effect.Effect<string, UnexpectedDiffResponseType | UnknownError> {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      octokit.rest.repos.compareCommitsWithBasehead({
        owner: context.pr.owner,
        repo: context.pr.repo,
        basehead: `${revision.baseSha}...${revision.headSha}`,
        mediaType: { format: "diff" },
      } as const),
    );
    // mediaType diffを指定するとレスポンスが文字列になります。
    if (typeof response.data !== "string") {
      return yield* new UnexpectedDiffResponseType();
    }
    return response.data;
  });
}

/**
 * ファイルごとのpatchから差分を組み立て、組み立てている間にPRが更新されていないことを確かめます。
 * `pulls.listFiles`はコミットを指定できず、取得した時点のPRの内容を返します。
 * 取得した後のbaseとheadが`revision`と違えば、別のコミットの差分が混ざった恐れがあるので失敗します。
 * 取得している途中だけ別のコミットに変えて、確かめる前に元のコミットへ戻された場合は見分けられません。
 */
function getPrFileDiffAt(
  octokit: Octokit,
  context: GitHubOutputContext,
  revision: PrRevision,
): Effect.Effect<PrFileDiff, PrUpdatedDuringCollection | UnknownError> {
  return Effect.gen(function* () {
    const fileDiff = yield* getPrFileDiff(octokit, context.pr);
    const actual = yield* getPrRevision(octokit, context.pr);
    if (actual.baseSha !== revision.baseSha || actual.headSha !== revision.headSha) {
      return yield* new PrUpdatedDuringCollection({ expected: revision, actual } as const);
    }
    return fileDiff;
  });
}

/**
 * GitHub出力向けに、`revision`の時点のPRの差分を取得します。
 * diff形式で取得できなかった場合は、エラーメッセージが勧める通りに、
 * `pulls.listFiles`のファイルごとのpatchから組み立てます。
 */
export function getPrDiff(
  octokit: Octokit,
  context: GitHubOutputContext,
  revision: PrRevision,
): Effect.Effect<Diff, PrDiffUnavailable> {
  return getPrDiffInDiffFormat(octokit, context, revision).pipe(
    Effect.map((text) => ({ text }) as const satisfies Diff),
    Effect.catch((diffFormatError) =>
      Effect.gen(function* () {
        yield* Effect.logWarning(
          "failed to get the PR diff in diff format; assembling it from per-file patches: " +
            describeError(diffFormatError),
        );
        const fileDiff = yield* getPrFileDiffAt(octokit, context, revision).pipe(
          Effect.mapError(
            (fileDiffError) => new PrDiffUnavailable({ diffFormatError, fileDiffError }),
          ),
        );
        const missing = describeMissing(fileDiff, diffFormatError);
        return {
          text: fileDiff.diff,
          ...(missing == null ? {} : { missing }),
        } as const satisfies Diff;
      }),
    ),
  );
}

/**
 * GitHub出力向けにPRのコミット一覧をAPIから取得し、コミットログの形に整えます。
 * 一覧はコミットを指定して取得できないので、`revision`のheadが含まれていることを確かめます。
 */
export function getPrCommitLog(
  octokit: Octokit,
  context: GitHubOutputContext,
  revision: PrRevision,
): Effect.Effect<CommitLog, PrUpdatedDuringCollection | UnknownError> {
  return Effect.gen(function* () {
    const allCommits = yield* Effect.tryPromise(() =>
      octokit.paginate(octokit.rest.pulls.listCommits, {
        owner: context.pr.owner,
        repo: context.pr.repo,
        pull_number: context.pr.prNumber,
        per_page: 100,
      } as const),
    );
    // 一覧が上限で打ち切られていなければ、headのコミットが含まれているはずです。
    // 含まれていなければ、取得している間にPRが更新されて別の時点の一覧になっています。
    // コミットが1件も無いPRと、上限で打ち切られた一覧では確かめられません。
    if (
      allCommits.length > 0 &&
      allCommits.length < maxListedCommits &&
      !allCommits.some((c) => c.sha === revision.headSha)
    ) {
      return yield* new PrUpdatedDuringCollection({ expected: revision } as const);
    }
    const log = allCommits
      .map((c) => {
        // まず入ってないことはないと思うので雑なフォールバック値を設定しています。
        const authorName = c.commit.author?.name ?? "unknown-author-name";
        const authorDate = c.commit.author?.date ?? "unknown-author-date";
        return `commit ${c.sha}
Author: ${authorName}
Date: ${authorDate}

    ${c.commit.message}
`;
      })
      .join("\n");
    return { log } as const satisfies CommitLog;
  });
}

/**
 * ローカル出力向けに、gitコマンドで差分を取得します。
 */
export function getLocalDiff(
  context: LocalOutputContext,
): Effect.Effect<Diff, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return commandString("git", ["diff", "--end-of-options", localRange(context)] as const).pipe(
    Effect.map((text) => ({ text }) as const satisfies Diff),
  );
}

/**
 * ローカル出力向けに、gitコマンドでコミットログを取得します。
 */
export function getLocalCommitLog(
  context: LocalOutputContext,
): Effect.Effect<CommitLog, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return commandString("git", ["log", "--end-of-options", localRange(context)] as const).pipe(
    Effect.map((log) => ({ log }) as const satisfies CommitLog),
  );
}
