/**
 * Claude Securityプラグインで変更をスキャンするための情報を決めるモジュール。
 *
 * スキャンには時間と利用量がかかるので、
 * 環境変数`KYOSEI_CLAUDE_SECURITY`でスキャンの深さが指定された場合だけスキャンします。
 * 指定が無ければ何もせず、今まで通りにレビューします。
 *
 * Claude Securityはチェックアウトしているコードを読むので、
 * スキャンする変更はチェックアウトの状態から決めます。
 * スキャンする変更を決められない場合は、
 * レビューを止めずに`claudeSecurity`の失敗として記録します。
 */

import { Config, Data, Effect, Option, Result, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process";
import { localBaseRef } from "./changeset";
import { commandString } from "./command";
import { describeError } from "./error-description";
import type { ReviewInfo, ReviewInfoFailure } from "./review-info";
import {
  type ClaudeSecurityScan,
  ClaudeSecurityEffortSchema,
  pickNonBlank,
  ShaSchema,
} from "./review-schema";

/** スキャンを有効にしてその深さを指定する環境変数の名前。 */
export const claudeSecurityEffortVariable = "KYOSEI_CLAUDE_SECURITY";

/** 環境変数の値がスキャンの深さとして解釈できない場合の失敗。 */
export class InvalidClaudeSecurityEffort extends Data.TaggedError("InvalidClaudeSecurityEffort")<{
  readonly value: string;
}> {
  override get message(): string {
    return (
      `${claudeSecurityEffortVariable} must be low, medium or high, ` +
      `but is ${JSON.stringify(this.value)}, so Claude Security did not scan`
    );
  }
}

/** チェックアウトしているコミットを読めなかった場合の失敗。 */
export class CheckoutUnreadable extends Data.TaggedError("CheckoutUnreadable")<{
  readonly output: string;
}> {
  override get message(): string {
    return (
      "git could not read the checked-out commit, " +
      "so Claude Security, which scans the checked-out code, did not scan " +
      `(output of git rev-list: ${JSON.stringify(this.output)})`
    );
  }
}

/** チェックアウトしているコミットがPRの変更を含んでいない場合の失敗。 */
export class CheckoutIsNotPullRequest extends Data.TaggedError("CheckoutIsNotPullRequest")<{
  readonly checkedOut: string;
  readonly head: string;
}> {
  override get message(): string {
    return (
      `the checked-out commit ${this.checkedOut} is neither the pull request's head ${this.head} ` +
      "nor a merge commit whose second parent in this clone is that head, " +
      "so Claude Security, which scans the checked-out code, did not scan"
    );
  }
}

/** PRのheadをチェックアウトしているが、差分の起点が分からない場合の失敗。 */
export class MergeBaseUnknown extends Data.TaggedError("MergeBaseUnknown")<{
  readonly head: string;
}> {
  override get message(): string {
    return (
      `the merge base of the pull request's head ${this.head} is unknown, ` +
      "so the change for Claude Security to scan could not be named"
    );
  }
}

/**
 * GitHub出力でPRのheadが分からない場合の失敗。
 * 差分を取得できたならheadも確定しているので、通常は起きません。
 */
export class PullRequestHeadUnknown extends Data.TaggedError("PullRequestHeadUnknown") {
  override get message(): string {
    return (
      "the pull request's head is unknown, " +
      "so the change for Claude Security to scan could not be named"
    );
  }
}

/** スキャンする変更を決められなかった場合の失敗。 */
type ClaudeSecurityScanError =
  | CheckoutUnreadable
  | CheckoutIsNotPullRequest
  | MergeBaseUnknown
  | PullRequestHeadUnknown
  | PlatformError;

/** 環境変数の値をスキャンの深さとして解釈します。 */
const decodeEffort = Schema.decodeUnknownOption(ClaudeSecurityEffortSchema);

/**
 * 環境変数からスキャンの深さを読みます。
 * 設定されていないか空白だけの場合は、スキャンしないので`Option.none`を返します。
 */
export function readClaudeSecurityEffort(): Effect.Effect<
  Option.Option<typeof ClaudeSecurityEffortSchema.Type>,
  InvalidClaudeSecurityEffort
> {
  return Effect.gen(function* () {
    const raw = yield* Config.option(Config.String(claudeSecurityEffortVariable)).pipe(
      // 読めない場合は設定されていない場合と同じく、今まで通りのレビューにします。
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const value = pickNonBlank(Option.getOrUndefined(raw));
    if (value == null) {
      return Option.none();
    }
    const effort = decodeEffort(value);
    if (Option.isNone(effort)) {
      return yield* new InvalidClaudeSecurityEffort({ value } as const);
    }
    return effort;
  });
}

/** `git rev-list --parents`の出力の1行から、コミットとその親を取り出します。 */
function parseCommitWithParents(output: string): Option.Option<readonly [string, ...string[]]> {
  const [commit, ...parents] = output.trim().split(/\s+/);
  const isSha = Schema.is(ShaSchema);
  return commit != null && isSha(commit) && parents.every(isSha)
    ? Option.some([commit, ...parents] as const)
    : Option.none();
}

/**
 * GitHub出力で、チェックアウトの状態からスキャンする変更を決めます。
 *
 * PRのheadをチェックアウトしている場合は、PRのbaseとのマージベースからの差分にします。
 * GitHub Actionsの`pull_request`イベントの既定のチェックアウトのように、
 * GitHubがPRのheadをbaseへマージしたコミットをチェックアウトしている場合は、
 * そのコミットと最初の親であるbaseとの差分にします。
 * どちらでもない場合は、チェックアウトしているコードがPRの変更ではないので失敗にします。
 */
function resolveGitHubScan(
  effort: typeof ClaudeSecurityEffortSchema.Type,
  head: string,
  mergeBase: string | undefined,
): Effect.Effect<
  ClaudeSecurityScan,
  ClaudeSecurityScanError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const output = yield* commandString("git", [
      "rev-list",
      "--parents",
      "--max-count=1",
      "HEAD",
    ] as const);
    const parsed = parseCommitWithParents(output);
    if (Option.isNone(parsed)) {
      return yield* new CheckoutUnreadable({ output } as const);
    }
    const [checkedOut, ...parents] = parsed.value;
    if (checkedOut === head) {
      if (mergeBase == null) {
        return yield* new MergeBaseUnknown({ head } as const);
      }
      return { effort, base: mergeBase } as const;
    }
    if (parents.length === 2 && parents[1] === head) {
      return { effort, commit: checkedOut } as const;
    }
    return yield* new CheckoutIsNotPullRequest({ checkedOut, head } as const);
  });
}

/** レビュー情報から、スキャンする変更を決めます。 */
function resolveClaudeSecurityScan(
  reviewInfo: ReviewInfo,
  effort: typeof ClaudeSecurityEffortSchema.Type,
): Effect.Effect<
  ClaudeSecurityScan,
  ClaudeSecurityScanError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  if (reviewInfo.context.output === "local") {
    // ローカル出力の差分と同じく、ベースブランチとの共通の祖先からHEADまでをスキャンします。
    return Effect.succeed({ effort, base: localBaseRef(reviewInfo.context) } as const);
  }
  const { headCommitId, mergeBaseCommitId } = reviewInfo;
  if (headCommitId == null) {
    return Effect.fail(new PullRequestHeadUnknown());
  }
  return resolveGitHubScan(effort, headCommitId, mergeBaseCommitId);
}

/**
 * 環境変数でスキャンが有効にされている場合に、スキャンする変更をレビュー情報に加えます。
 * 差分が無い場合はレビュー自体をしないので、何も加えません。
 * 決められなかった場合は、理由を`claudeSecurity`の失敗としてレビュー情報に加えます。
 */
export function addClaudeSecurityScan(
  reviewInfo: ReviewInfo,
): Effect.Effect<ReviewInfo, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const scan = yield* readClaudeSecurityEffort().pipe(
      Effect.flatMap((effort) =>
        Option.isNone(effort) || reviewInfo.diff == null
          ? Effect.succeed(Option.none<ClaudeSecurityScan>())
          : resolveClaudeSecurityScan(reviewInfo, effort.value).pipe(Effect.map(Option.some)),
      ),
      Effect.mapError(
        (error) =>
          ({
            keys: ["claudeSecurity"],
            message: describeError(error),
          }) as const satisfies ReviewInfoFailure,
      ),
      Effect.tapError((failure) =>
        Effect.logWarning(`failed to get claudeSecurity: ${failure.message}`),
      ),
      Effect.result,
    );
    if (Result.isFailure(scan)) {
      return {
        ...reviewInfo,
        failures: [...reviewInfo.failures, scan.failure],
      } as const satisfies ReviewInfo;
    }
    return Option.isNone(scan.success)
      ? reviewInfo
      : ({ ...reviewInfo, claudeSecurity: scan.success.value } as const satisfies ReviewInfo);
  });
}
