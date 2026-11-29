/**
 * 変更セットの取得を行うモジュール。
 * GitHub出力ではOctokit経由でGitHub APIから取得し、
 * ローカル出力ではcontextに解決済みのブランチ情報を使って
 * gitコマンドで取得します。
 * 差分とコミットログは片方だけ失敗することがあるので、別々に取得します。
 */

import { Data, Effect } from "effect";
import type { UnknownError } from "effect/Cause";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process";
import type { Octokit } from "octokit";
import { commandString } from "./command";
import type { GitHubOutputContext, LocalOutputContext, ReviewContext } from "./context-type";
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
  /** PRのheadコミットSHA。GitHub出力時のみ設定されます。 */
  readonly headCommitId?: string;
}

/** ローカル出力でdiffとlogに渡すコミットの範囲。 */
function localRange(context: LocalOutputContext): string {
  const base =
    context.remoteName != null ? `${context.remoteName}/${context.baseBranch}` : context.baseBranch;
  return `${base}...HEAD`;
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
 * GitHub出力向けにPRの差分をdiff形式で取得します。
 * 変更されたファイルが多すぎるPRなどでは、GitHub APIがdiff形式の取得を拒否して失敗します。
 */
function getPrDiffInDiffFormat(
  octokit: Octokit,
  context: GitHubOutputContext,
): Effect.Effect<string, UnexpectedDiffResponseType | UnknownError> {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      octokit.rest.pulls.get({
        owner: context.pr.owner,
        repo: context.pr.repo,
        pull_number: context.pr.prNumber,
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
 * GitHub出力向けにPRの差分を取得します。
 * diff形式で取得できなかった場合は、エラーメッセージが勧める通りに、
 * `pulls.listFiles`のファイルごとのpatchから組み立てます。
 */
function getPrDiff(
  octokit: Octokit,
  context: GitHubOutputContext,
): Effect.Effect<Diff, PrDiffUnavailable> {
  return getPrDiffInDiffFormat(octokit, context).pipe(
    Effect.map((text) => ({ text }) as const satisfies Diff),
    Effect.catch((diffFormatError) =>
      Effect.gen(function* () {
        yield* Effect.logWarning(
          "failed to get the PR diff in diff format; assembling it from per-file patches: " +
            describeError(diffFormatError),
        );
        const fileDiff = yield* getPrFileDiff(octokit, context.pr).pipe(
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
 */
function getPrCommitLog(
  octokit: Octokit,
  context: GitHubOutputContext,
): Effect.Effect<CommitLog, UnknownError> {
  return Effect.gen(function* () {
    const allCommits = yield* Effect.tryPromise(() =>
      octokit.paginate(octokit.rest.pulls.listCommits, {
        owner: context.pr.owner,
        repo: context.pr.repo,
        pull_number: context.pr.prNumber,
        per_page: 100,
      } as const),
    );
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
    // コミット一覧の最後のエントリからPRのheadコミットSHAを取得します。
    // GitHub APIの`pulls.listCommits`は時系列昇順(古い順)で返すため、
    // ページネーションで全件取得した配列の末尾がPRのheadコミットに相当します。
    // `pulls.get`にmediaType diffを指定するとレスポンスが文字列になりhead SHAが取れないため、
    // コミット一覧から取得しています。
    const lastCommit = allCommits.at(-1);
    return {
      log,
      ...(lastCommit != null ? { headCommitId: lastCommit.sha } : {}),
    } as const satisfies CommitLog;
  });
}

/**
 * レビューコンテキストに応じて差分を取得します。
 */
export function getDiff(
  octokit: Octokit,
  context: ReviewContext,
): Effect.Effect<Diff, PrDiffUnavailable | PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  if (context.output === "github") {
    return getPrDiff(octokit, context);
  }
  return commandString("git", ["diff", "--end-of-options", localRange(context)] as const).pipe(
    Effect.map((text) => ({ text }) as const satisfies Diff),
  );
}

/**
 * レビューコンテキストに応じてコミットログを取得します。
 */
export function getCommitLog(
  octokit: Octokit,
  context: ReviewContext,
): Effect.Effect<CommitLog, PlatformError | UnknownError, ChildProcessSpawner.ChildProcessSpawner> {
  if (context.output === "github") {
    return getPrCommitLog(octokit, context);
  }
  return commandString("git", ["log", "--end-of-options", localRange(context)] as const).pipe(
    Effect.map((log) => ({ log }) as const satisfies CommitLog),
  );
}
