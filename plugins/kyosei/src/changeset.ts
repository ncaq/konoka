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

/**
 * GitHub出力向けにPRの差分をdiff形式で取得します。
 * 変更されたファイルが多すぎるPRなどでは、GitHub APIがdiff形式の取得を拒否して失敗します。
 */
function getPrDiff(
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
      }),
    );
    // mediaType diffを指定するとレスポンスが文字列になります。
    if (typeof response.data !== "string") {
      return yield* new UnexpectedDiffResponseType();
    }
    return response.data;
  });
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
      }),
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
    };
  });
}

/**
 * レビューコンテキストに応じて差分を取得します。
 */
export function getDiff(
  octokit: Octokit,
  context: ReviewContext,
): Effect.Effect<
  string,
  UnexpectedDiffResponseType | PlatformError | UnknownError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  if (context.output === "github") {
    return getPrDiff(octokit, context);
  }
  return commandString("git", ["diff", "--end-of-options", localRange(context)]);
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
  return commandString("git", ["log", "--end-of-options", localRange(context)]).pipe(
    Effect.map((log) => ({ log })),
  );
}
