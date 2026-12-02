/**
 * レビュー情報を統合して取得するモジュール。
 * 差分、コミットログ、会話の取得を1回の呼び出しで行います。
 * PRが特定できかつ前回kyoseiレビューがある場合は、増分changesetも併せて返します。
 * 一部の取得に失敗しても全体は失敗させず、取れた分と失敗の内容を返します。
 */

import { Array as Arr, Effect, Option, Result, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { Octokit } from "octokit";
import {
  type CommitLog,
  type Diff,
  getLocalCommitLog,
  getLocalDiff,
  getPrCommitLog,
  getPrDiff,
  getPrMergeBase,
  getPrRevision,
  type PrRevision,
} from "./changeset";
import type { GitHubOutputContext, LocalOutputContext, ReviewContext } from "./context-type";
import type { Conversation } from "./conversation";
import { getConversation } from "./conversation";
import { describeError } from "./error-description";
import { getIncrementalChangeset, type IncrementalChangesetSchema } from "./incremental-changeset";
import { pickPreviousKyoseiReview, type PreviousReviewSchema } from "./previous-review";
import type { ClaudeSecurityScan } from "./review-schema";

/** 取得に失敗するとパスJSONから省かれるか、一部が欠けるキー。 */
export const ReviewInfoKeySchema = Schema.Literals([
  "patch",
  "commits",
  "changesetMetadata",
  "conversation",
  "claudeSecurity",
] as const);

/**
 * 取得に失敗した情報1件分。
 * `keys`はその失敗の影響を受けたキーです。
 * パスJSONにそのキーが無ければ取得できず、あれば一部が欠けています。
 */
export const ReviewInfoFailureSchema = Schema.Struct({
  keys: Schema.NonEmptyArray(ReviewInfoKeySchema),
  message: Schema.NonEmptyString,
} as const);

export type ReviewInfoFailure = typeof ReviewInfoFailureSchema.Type;

/**
 * レビュー情報。
 * 取得に失敗した情報は省かれ、代わりに`failures`へ失敗の内容が入ります。
 * 差分は一部が欠けていても含まれ、欠けた内容は`failures`に入ります。
 * conversationはPRが特定できた場合のみ含まれます。
 */
export interface ReviewInfo {
  readonly context: ReviewContext;
  readonly diff?: string;
  readonly commitLog?: CommitLog;
  /**
   * 差分を取得した時点のPRのheadコミットSHA。レビューの投稿先です。
   * GitHub出力時のみ設定されます。
   */
  readonly headCommitId?: string;
  /**
   * 差分の起点になった、PRのbaseとheadのマージベースのコミットSHA。
   * レビューした差分を次回のレビューで特定するために、レビューと一緒に記録します。
   * GitHub出力時のみ設定され、取得に失敗した場合は省かれます。
   */
  readonly mergeBaseCommitId?: string;
  readonly conversation?: Conversation;
  readonly previousReview?: typeof PreviousReviewSchema.Type;
  readonly incrementalChangeset?: typeof IncrementalChangesetSchema.Type;
  /**
   * Claude Securityでスキャンする変更。
   * 環境変数でスキャンが有効にされていて、スキャンする変更を決められた場合だけ設定されます。
   */
  readonly claudeSecurity?: ClaudeSecurityScan;
  readonly failures: readonly ReviewInfoFailure[];
}

/**
 * 取得を試み、失敗した場合は省くキーと失敗の内容を`ReviewInfoFailure`として返します。
 */
function attempt<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  keys: ReviewInfoFailure["keys"],
): Effect.Effect<Result.Result<A, ReviewInfoFailure>, never, R> {
  return effect.pipe(
    Effect.mapError(
      (error) => ({ keys, message: describeError(error) }) as const satisfies ReviewInfoFailure,
    ),
    Effect.tapError((failure) =>
      Effect.logWarning(`failed to get ${failure.keys.join(", ")}: ${failure.message}`),
    ),
    Effect.result,
  );
}

/** 差分とコミットログの取得結果。 */
interface Changeset {
  readonly diff?: Diff;
  readonly commitLog?: CommitLog;
  /** 差分を取得した時点のPRのbaseとheadのコミット。GitHub出力時のみ設定されます。 */
  readonly revision?: PrRevision;
  /** `revision`のbaseとheadのマージベースのコミット。取得に失敗した場合は省かれます。 */
  readonly mergeBaseSha?: string;
  readonly failures: readonly ReviewInfoFailure[];
}

/** 差分とコミットログの取得の成否を`Changeset`にまとめます。 */
function summarizeChangeset(
  diffResult: Result.Result<Diff, ReviewInfoFailure>,
  commitLogResult: Result.Result<CommitLog, ReviewInfoFailure>,
): Changeset {
  const diff = Result.getOrUndefined(diffResult);
  const commitLog = Result.getOrUndefined(commitLogResult);
  // 差分は取れても一部が欠けていることがあるので、その場合も`patch`の失敗として記録します。
  const diffFailures = Result.match(diffResult, {
    onFailure: (failure) => [failure] as const,
    onSuccess: ({ missing }) =>
      missing == null ? ([] as const) : ([{ keys: ["patch"], message: missing }] as const),
  } as const);
  return {
    ...(diff == null ? {} : { diff }),
    ...(commitLog == null ? {} : { commitLog }),
    failures: [...diffFailures, ...Arr.getFailures([commitLogResult] as const)] as const,
  } as const satisfies Changeset;
}

/** ローカル出力向けに、差分とコミットログを並列で取得します。 */
function getLocalChangeset(
  context: LocalOutputContext,
): Effect.Effect<Changeset, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.all(
    [
      attempt(getLocalDiff(context), ["patch"] as const),
      attempt(getLocalCommitLog(context), ["commits"] as const),
    ] as const,
    { concurrency: "unbounded" } as const,
  ).pipe(
    Effect.map(([diffResult, commitLogResult]) => summarizeChangeset(diffResult, commitLogResult)),
  );
}

/**
 * GitHub出力向けに、差分とコミットログを取得します。
 * 最初にPRのbaseとheadのコミットを確定させ、そのコミットの差分を取得します。
 * レビューは確定させたheadに投稿するので、取得している間にPRが更新されても、
 * レビューした差分と投稿先のコミットが食い違いません。
 * コミットを確定できなければ、差分とコミットログも取得しません。
 *
 * 差分の起点になるマージベースも取得します。
 * 取得に失敗してもレビューはできるので、失敗としては記録せずに省きます。
 * 省いた場合は、今回も次回も前回の判定を引き継がずに通常のレビューを行います。
 */
function getGitHubChangeset(
  octokit: Octokit,
  context: GitHubOutputContext,
): Effect.Effect<Changeset> {
  return Effect.gen(function* () {
    const revisionResult = yield* attempt(getPrRevision(octokit, context.pr), [
      "patch",
      "commits",
      "changesetMetadata",
    ] as const);
    if (Result.isFailure(revisionResult)) {
      return { failures: [revisionResult.failure] as const } as const satisfies Changeset;
    }
    const revision = revisionResult.success;
    const [diffResult, commitLogResult, mergeBaseResult] = yield* Effect.all(
      [
        attempt(getPrDiff(octokit, context, revision), ["patch"] as const),
        attempt(getPrCommitLog(octokit, context, revision), ["commits"] as const),
        getPrMergeBase(octokit, context.pr, revision).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`failed to get the merge base: ${describeError(error)}`),
          ),
          Effect.result,
        ),
      ] as const,
      { concurrency: "unbounded" } as const,
    );
    const mergeBaseSha = Result.getOrUndefined(mergeBaseResult);
    return {
      ...summarizeChangeset(diffResult, commitLogResult),
      revision,
      ...(mergeBaseSha == null ? {} : { mergeBaseSha }),
    } as const satisfies Changeset;
  });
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
    const [changeset, conversationResult] = yield* Effect.all(
      [
        context.output === "github"
          ? getGitHubChangeset(octokit, context)
          : getLocalChangeset(context),
        pr == null
          ? Effect.succeed(Result.succeed(undefined))
          : attempt(getConversation(octokit, pr), ["conversation"] as const),
      ] as const,
      { concurrency: "unbounded" } as const,
    );

    const { diff, commitLog, revision, mergeBaseSha } = changeset;
    const conversation = Result.getOrUndefined(conversationResult);
    const failures = [
      ...changeset.failures,
      ...Arr.getFailures([conversationResult] as const),
    ] as const;
    const reviewInfo = {
      context,
      ...(diff == null ? {} : { diff: diff.text }),
      ...(commitLog == null ? {} : { commitLog }),
      ...(revision == null ? {} : { headCommitId: revision.headSha }),
      ...(mergeBaseSha == null ? {} : { mergeBaseCommitId: mergeBaseSha }),
      ...(conversation == null ? {} : { conversation }),
      failures,
    } as const satisfies ReviewInfo;

    if (pr == null || conversation == null || revision == null) {
      return reviewInfo;
    }
    const previousReviewOption = pickPreviousKyoseiReview(conversation);
    if (Option.isNone(previousReviewOption)) {
      return reviewInfo;
    }

    const previousReview = previousReviewOption.value;
    // 前回のレビューが記録した差分の両端と、今回の差分を取得したのと同じ両端を比べて、
    // レビューする差分が前回と同一かを確かめます。
    const reviewedMergeBase = previousReview.metadata.mergeBase;
    const incrementalChangeset = yield* getIncrementalChangeset(
      octokit,
      pr,
      {
        headSha: previousReview.metadata.commit,
        ...(reviewedMergeBase === "unknown" ? {} : { mergeBaseSha: reviewedMergeBase }),
      } as const,
      {
        headSha: revision.headSha,
        ...(mergeBaseSha == null ? {} : { mergeBaseSha }),
      } as const,
    );

    return { ...reviewInfo, previousReview, incrementalChangeset } as const satisfies ReviewInfo;
  });
}
