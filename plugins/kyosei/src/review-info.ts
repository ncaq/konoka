/**
 * レビュー情報を統合して取得するモジュール。
 * 差分、コミットログ、会話の取得を1回の呼び出しで行います。
 * PRが特定できかつ前回kyoseiレビューがある場合は、増分changesetも併せて返します。
 * 一部の取得に失敗しても全体は失敗させず、取れた分と失敗の内容を返します。
 */

import { inspect } from "node:util";
import { Array as Arr, Effect, Option, Result, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { Octokit } from "octokit";
import { type CommitLog, getCommitLog, getDiff } from "./changeset";
import type { ReviewContext } from "./context-type";
import type { Conversation } from "./conversation";
import { getConversation } from "./conversation";
import { getIncrementalChangeset, type IncrementalChangesetSchema } from "./incremental-changeset";
import { pickPreviousKyoseiReview, type PreviousReviewSchema } from "./previous-review";

/** 取得に失敗した時にパスJSONから省かれるキー。 */
export const ReviewInfoKeySchema = Schema.Literals([
  "patch",
  "commits",
  "changesetMetadata",
  "conversation",
]);

/** 取得に失敗した情報1件分。`keys`はその失敗によってパスJSONから省かれたキーです。 */
export const ReviewInfoFailureSchema = Schema.Struct({
  keys: Schema.NonEmptyArray(ReviewInfoKeySchema),
  message: Schema.NonEmptyString,
});

export type ReviewInfoFailure = typeof ReviewInfoFailureSchema.Type;

/**
 * レビュー情報。
 * 取得に失敗した情報は省かれ、代わりに`failures`へ失敗の内容が入ります。
 * conversationはPRが特定できた場合のみ含まれます。
 */
export interface ReviewInfo {
  readonly context: ReviewContext;
  readonly diff?: string;
  readonly commitLog?: CommitLog;
  readonly conversation?: Conversation;
  readonly previousReview?: typeof PreviousReviewSchema.Type;
  readonly incrementalChangeset?: typeof IncrementalChangesetSchema.Type;
  readonly failures: readonly ReviewInfoFailure[];
}

/**
 * エラーと、その`cause`を辿った原因を、1つの文字列にまとめます。
 * `Effect.tryPromise`の失敗は汎用の`UnknownError`になり、
 * APIが返した失敗の内容は`cause`の側にあるためです。
 */
function describeError(error: unknown): string {
  const descriptions: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current != null && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      descriptions.push(
        current.message === "" ? current.name : `${current.name}: ${current.message}`,
      );
      current = current.cause;
    } else {
      descriptions.push(typeof current === "string" ? current : inspect(current));
      current = undefined;
    }
  }
  const description = descriptions.join("\nCaused by: ");
  // `ReviewInfoFailureSchema`の`message`は空にできないので、何も分からない場合も文字列を入れます。
  return description === "" ? "unknown error" : description;
}

/**
 * 取得を試み、失敗した場合は省くキーと失敗の内容を`ReviewInfoFailure`として返します。
 */
function attempt<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  keys: ReviewInfoFailure["keys"],
): Effect.Effect<Result.Result<A, ReviewInfoFailure>, never, R> {
  return effect.pipe(
    Effect.mapError((error): ReviewInfoFailure => ({ keys, message: describeError(error) })),
    Effect.tapError((failure) =>
      Effect.logWarning(`failed to get ${failure.keys.join(", ")}: ${failure.message}`),
    ),
    Effect.result,
  );
}

/**
 * レビューコンテキストに応じてレビュー情報を統合的に取得します。
 * 差分とコミットログと、PRが特定できている場合はconversationを並列で取得します。
 * 前回kyoseiレビューが復元できかつ`headCommitId`が取れている場合のみ、増分changesetを追加で取得します。
 */
export function getReviewInfo(
  octokit: Octokit,
  context: ReviewContext,
): Effect.Effect<ReviewInfo, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const pr = context.pr;
    const [diffResult, commitLogResult, conversationResult] = yield* Effect.all(
      [
        attempt(getDiff(octokit, context), ["patch"]),
        attempt(
          getCommitLog(octokit, context),
          // GitHub出力では`changesetMetadata`の`headCommitId`もコミット一覧から得ています。
          context.output === "github" ? ["commits", "changesetMetadata"] : ["commits"],
        ),
        pr == null
          ? Effect.succeed(Result.succeed(undefined))
          : attempt(getConversation(octokit, pr), ["conversation"]),
      ],
      { concurrency: "unbounded" },
    );

    const diff = Result.getOrUndefined(diffResult);
    const commitLog = Result.getOrUndefined(commitLogResult);
    const conversation = Result.getOrUndefined(conversationResult);
    const failures = Arr.getFailures([diffResult, commitLogResult, conversationResult]);
    const reviewInfo: ReviewInfo = {
      context,
      ...(diff == null ? {} : { diff }),
      ...(commitLog == null ? {} : { commitLog }),
      ...(conversation == null ? {} : { conversation }),
      failures,
    };

    const headCommitId = commitLog?.headCommitId;
    if (pr == null || conversation == null || headCommitId == null) {
      return reviewInfo;
    }
    const previousReviewOption = pickPreviousKyoseiReview(conversation);
    if (Option.isNone(previousReviewOption)) {
      return reviewInfo;
    }

    const previousReview = previousReviewOption.value;
    const incrementalChangeset = yield* getIncrementalChangeset(
      octokit,
      pr,
      previousReview.metadata.commit,
      headCommitId,
    );

    return { ...reviewInfo, previousReview, incrementalChangeset };
  });
}
