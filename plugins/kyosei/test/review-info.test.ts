import { it } from "@effect/vitest";
import { Cause, Data, Effect, Option, Schema } from "effect";
import { systemError } from "effect/PlatformError";
import type { Octokit } from "octokit";
import { beforeEach, describe, expect, vi } from "vitest";
import {
  getLocalCommitLog,
  getLocalDiff,
  getPrCommitLog,
  getPrDiff,
  getPrMergeBase,
  getPrRevision,
  PrDiffUnavailable,
  PrUpdatedDuringCollection,
} from "../src/changeset";
import type { GitHubOutputContext, LocalOutputContext } from "../src/context-type";
import { getConversation } from "../src/conversation";
import { getIncrementalChangeset, IncrementalChangesetSchema } from "../src/incremental-changeset";
import { pickPreviousKyoseiReview, PreviousReviewSchema } from "../src/previous-review";
import { getReviewInfo } from "../src/review-info";
import { fakeChildProcessSpawner } from "./fake-command";

vi.mock("../src/changeset", async () => {
  const actual = await vi.importActual<typeof import("../src/changeset")>("../src/changeset");
  return {
    ...actual,
    getLocalDiff: vi.fn(),
    getLocalCommitLog: vi.fn(),
    getPrRevision: vi.fn(),
    getPrMergeBase: vi.fn(),
    getPrDiff: vi.fn(),
    getPrCommitLog: vi.fn(),
  } as const;
});

vi.mock("../src/conversation", () => ({
  getConversation: vi.fn(),
}));

vi.mock("../src/previous-review", async () => {
  const actual =
    await vi.importActual<typeof import("../src/previous-review")>("../src/previous-review");
  return {
    ...actual,
    pickPreviousKyoseiReview: vi.fn(),
  };
});

vi.mock("../src/incremental-changeset", async () => {
  const actual = await vi.importActual<typeof import("../src/incremental-changeset")>(
    "../src/incremental-changeset",
  );
  return {
    ...actual,
    getIncrementalChangeset: vi.fn(),
  };
});

const mockedGetLocalDiff = vi.mocked(getLocalDiff);
const mockedGetLocalCommitLog = vi.mocked(getLocalCommitLog);
const mockedGetPrRevision = vi.mocked(getPrRevision);
const mockedGetPrMergeBase = vi.mocked(getPrMergeBase);
const mockedGetPrDiff = vi.mocked(getPrDiff);
const mockedGetPrCommitLog = vi.mocked(getPrCommitLog);
const mockedGetConversation = vi.mocked(getConversation);
const mockedPickPrevious = vi.mocked(pickPreviousKyoseiReview);
const mockedGetIncremental = vi.mocked(getIncrementalChangeset);

const dummyOctokit = {} as const as unknown as Octokit;
const dummyDiff = { text: "diff" } as const;
const dummyCommitLog = { log: "log" } as const;
const dummyRevision = {
  baseSha: "ba5eba11ba5eba11ba5eba11ba5eba11ba5eba11",
  headSha: "feedfacefeedfacefeedfacefeedfacefeedface",
} as const;
/** `dummyRevision`のbaseとheadのマージベース。 */
const dummyMergeBase = "0123456701234567012345670123456701234567";
const dummyConversation = {
  title: "PR",
  body: "",
  author: "user",
  url: "https://github.com/test/repo/pull/1",
  comments: [],
  reviews: [],
  reviewThreads: [],
} as const;

const previousReviewInput = {
  reviewId: "R1",
  event: "APPROVED",
  submittedAt: "2026-04-01T00:00:00Z",
  metadata: {
    commit: "abcdef1abcdef1abcdef1abcdef1abcdef1abcd1",
    mergeBase: "7654321076543210765432107654321076543210",
    pr: 1,
    kyoseiVersion: "3.3.0",
    kyoseiActionVersion: "unknown",
    claudeCodeVersion: "unknown",
    model: "claude-opus-4-7",
    execution: "Claude Code CLI",
  },
} as const;
const dummyPreviousReview = Schema.decodeUnknownSync(PreviousReviewSchema)(previousReviewInput);
/** マージベースを記録するようになる前に投稿されたレビュー。フッターにマージベースの行がありません。 */
const legacyPreviousReview = Schema.decodeUnknownSync(PreviousReviewSchema)({
  ...previousReviewInput,
  metadata: { ...previousReviewInput.metadata, mergeBase: undefined },
} as const);
const dummyIncrementalChangeset = Schema.decodeUnknownSync(IncrementalChangesetSchema)({
  baseSha: "abcdef1abcdef1abcdef1abcdef1abcdef1abcd1",
  headSha: "feedfacefeedfacefeedfacefeedfacefeedface",
  baseTreeSha: "aaa0000000000000000000000000000000000000",
  headTreeSha: "aaa0000000000000000000000000000000000000",
  status: "tree-identical",
} as const);

const githubContext = {
  output: "github",
  host: "github.com",
  pr: { owner: "test", repo: "repo", prNumber: 1 },
} as const satisfies GitHubOutputContext;

const localContextWithPr = {
  output: "local",
  pr: { owner: "test", repo: "repo", prNumber: 1 },
  baseBranch: "master",
  remoteName: "origin",
} as const satisfies LocalOutputContext;

/** octokitの`HttpError`を模したエラーです。 */
class FakeHttpError extends Error {
  override readonly name = "HttpError";
}

/** conversationの取得の失敗を模したエラーです。 */
class FakeConversationError extends Data.TaggedError("FakeConversationError")<{
  readonly detail: string;
}> {
  override get message(): string {
    return this.detail;
  }
}

/** `Effect.tryPromise`がAPIの失敗を包んだ時と同じ形の失敗です。 */
function tryPromiseFailure(message: string): Cause.UnknownError {
  return new Cause.UnknownError(
    new FakeHttpError(message),
    "An error occurred in Effect.tryPromise",
  );
}

const tooLargeDiffMessage =
  "Sorry, the diff exceeded the maximum number of files (300). " +
  "Consider using 'List pull requests files' API or locally cloning the repository instead.";

/** diff形式でもファイルごとのpatchからも差分を取れなかった失敗です。 */
function diffUnavailable(fileDiffMessage: string): PrDiffUnavailable {
  return new PrDiffUnavailable({
    diffFormatError: tryPromiseFailure(tooLargeDiffMessage),
    fileDiffError: tryPromiseFailure(fileDiffMessage),
  } as const);
}

const noCommandLayer = fakeChildProcessSpawner(() =>
  Effect.die(new Error("ChildProcessSpawner should not be invoked")),
);

describe("getReviewInfo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetLocalDiff.mockReturnValue(Effect.succeed(dummyDiff));
    mockedGetLocalCommitLog.mockReturnValue(Effect.succeed(dummyCommitLog));
    mockedGetPrRevision.mockReturnValue(Effect.succeed(dummyRevision));
    mockedGetPrMergeBase.mockReturnValue(Effect.succeed(dummyMergeBase));
    mockedGetPrDiff.mockReturnValue(Effect.succeed(dummyDiff));
    mockedGetPrCommitLog.mockReturnValue(Effect.succeed(dummyCommitLog));
    mockedGetConversation.mockReturnValue(Effect.succeed(dummyConversation));
    mockedPickPrevious.mockReturnValue(Option.none());
    mockedGetIncremental.mockReturnValue(Effect.succeed(dummyIncrementalChangeset));
  });

  it.layer(noCommandLayer)((it) => {
    it.effect("PRが特定できている場合は差分とコミットログとconversationを取得する", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo.context).toBe(localContextWithPr);
        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo.conversation).toBe(dummyConversation);
        expect(reviewInfo.failures).toEqual([] as const);
        expect(mockedGetLocalDiff).toHaveBeenCalledWith(localContextWithPr);
        expect(mockedGetLocalCommitLog).toHaveBeenCalledWith(localContextWithPr);
        expect(mockedGetConversation).toHaveBeenCalledWith(dummyOctokit, localContextWithPr.pr);
      }),
    );

    it.effect("ローカル出力ではPRのコミットを確定させずheadCommitIdも含まない", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo).not.toHaveProperty("headCommitId");
        expect(reviewInfo).not.toHaveProperty("mergeBaseCommitId");
        expect(mockedGetPrRevision).not.toHaveBeenCalled();
        expect(mockedGetPrMergeBase).not.toHaveBeenCalled();
        expect(mockedGetPrDiff).not.toHaveBeenCalled();
        expect(mockedGetPrCommitLog).not.toHaveBeenCalled();
      }),
    );

    it.effect("PRが特定できていない場合はconversationを取得せず含まない", () =>
      Effect.gen(function* () {
        const context = {
          output: "local",
          baseBranch: "master",
        } as const satisfies LocalOutputContext;

        const reviewInfo = yield* getReviewInfo(dummyOctokit, context);

        expect(reviewInfo.context).toBe(context);
        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo).not.toHaveProperty("conversation");
        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(reviewInfo.failures).toEqual([] as const);
        expect(mockedGetConversation).not.toHaveBeenCalled();
        expect(mockedGetIncremental).not.toHaveBeenCalled();
      }),
    );

    it.effect("GitHub出力モードでもPRがあればconversationを取得する", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.conversation).toBe(dummyConversation);
      }),
    );

    it.effect("GitHub出力では最初に確定させたコミットで差分とコミットログを取得する", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        // レビューの投稿先は、差分を取得したのと同じheadのコミットです。
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        // 差分の起点も、差分を取得したのと同じbaseとheadから調べます。
        expect(reviewInfo.mergeBaseCommitId).toBe(dummyMergeBase);
        expect(reviewInfo.failures).toEqual([] as const);
        expect(mockedGetPrRevision).toHaveBeenCalledTimes(1);
        expect(mockedGetPrRevision).toHaveBeenCalledWith(dummyOctokit, githubContext.pr);
        expect(mockedGetPrMergeBase).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext.pr,
          dummyRevision,
        );
        expect(mockedGetPrDiff).toHaveBeenCalledWith(dummyOctokit, githubContext, dummyRevision);
        expect(mockedGetPrCommitLog).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext,
          dummyRevision,
        );
        expect(mockedGetLocalDiff).not.toHaveBeenCalled();
        expect(mockedGetLocalCommitLog).not.toHaveBeenCalled();
      }),
    );

    it.effect("previousReviewが取れてheadCommitIdもあればincrementalChangesetも返す", () =>
      Effect.gen(function* () {
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.previousReview).toBe(dummyPreviousReview);
        expect(reviewInfo.incrementalChangeset).toBe(dummyIncrementalChangeset);
        // 前回のレビューが記録した差分の両端と、今回の差分を取得したのと同じ両端で判定します。
        // 起点も渡すのは、headのツリーが同じでも差分の起点が変わっていれば、レビューする差分が変わるためです。
        expect(mockedGetIncremental).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext.pr,
          {
            mergeBaseSha: dummyPreviousReview.metadata.mergeBase,
            headSha: dummyPreviousReview.metadata.commit,
          },
          { mergeBaseSha: dummyMergeBase, headSha: dummyRevision.headSha },
        );
      }),
    );

    it.effect("前回のレビューがマージベースを記録していなければ起点を渡さずに判定する", () =>
      Effect.gen(function* () {
        // 現在のマージベースで代用すると、差分の起点が変わったことに気付けません。
        mockedPickPrevious.mockReturnValue(Option.some(legacyPreviousReview));

        yield* getReviewInfo(dummyOctokit, githubContext);

        expect(legacyPreviousReview.metadata.mergeBase).toBe("unknown");
        expect(mockedGetIncremental).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext.pr,
          { headSha: dummyPreviousReview.metadata.commit },
          { mergeBaseSha: dummyMergeBase, headSha: dummyRevision.headSha },
        );
      }),
    );

    it.effect("マージベースの取得に失敗してもレビュー情報は返し、起点を渡さずに判定する", () =>
      Effect.gen(function* () {
        mockedGetPrMergeBase.mockReturnValue(Effect.fail(tryPromiseFailure("Server Error")));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        // マージベースが無くてもレビューはできるので、失敗としては記録しません。
        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        expect(reviewInfo).not.toHaveProperty("mergeBaseCommitId");
        expect(reviewInfo.failures).toEqual([] as const);
        expect(mockedGetIncremental).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext.pr,
          {
            mergeBaseSha: dummyPreviousReview.metadata.mergeBase,
            headSha: dummyPreviousReview.metadata.commit,
          },
          { headSha: dummyRevision.headSha },
        );
      }),
    );

    it.effect("previousReviewが取れてもheadCommitIdが無ければincrementalChangesetは省く", () =>
      Effect.gen(function* () {
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedGetIncremental).not.toHaveBeenCalled();
      }),
    );

    it.effect("previousReviewが取れなければincrementalChangesetも省く", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedGetIncremental).not.toHaveBeenCalled();
      }),
    );

    it.effect("差分の取得に失敗しても残りの情報を返し、失敗の原因を含めて記録する", () =>
      Effect.gen(function* () {
        mockedGetPrDiff.mockReturnValue(Effect.fail(diffUnavailable("Server Error")));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo).not.toHaveProperty("diff");
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        expect(reviewInfo.conversation).toBe(dummyConversation);
        expect(reviewInfo.previousReview).toBe(dummyPreviousReview);
        expect(reviewInfo.incrementalChangeset).toBe(dummyIncrementalChangeset);
        expect(reviewInfo.failures).toEqual([
          {
            keys: ["patch"],
            message: (
              [
                "PrDiffUnavailable: " +
                  "failed to get the PR diff both in diff format and from per-file patches",
                "diff format: UnknownError: An error occurred in Effect.tryPromise",
                `Caused by: HttpError: ${tooLargeDiffMessage}`,
                "per-file patches: UnknownError: An error occurred in Effect.tryPromise",
                "Caused by: HttpError: Server Error",
              ] as const
            ).join("\n"),
          },
        ] as const);
      }),
    );

    it.effect("差分の一部が欠けている場合は差分を返した上で欠けた内容を記録する", () =>
      Effect.gen(function* () {
        const missing =
          "以下の1件のファイルは、GitHub APIが差分を返さなかったので含まれていません。";
        mockedGetPrDiff.mockReturnValue(Effect.succeed({ text: "partial diff", missing } as const));
        mockedGetPrCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("Server Error")));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe("partial diff");
        expect(reviewInfo.failures).toEqual([
          { keys: ["patch"], message: missing },
          {
            keys: ["commits"],
            message: (
              [
                "UnknownError: An error occurred in Effect.tryPromise",
                "Caused by: HttpError: Server Error",
              ] as const
            ).join("\n"),
          },
        ] as const);
      }),
    );

    it.effect("GitHub出力でコミット一覧の取得に失敗してもheadCommitIdは失わない", () =>
      Effect.gen(function* () {
        mockedGetPrCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("Server Error")));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo.conversation).toBe(dummyConversation);
        // headCommitIdはコミット一覧ではなくPRそのものから得ているので、増分の判定もできます。
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        expect(reviewInfo.previousReview).toBe(dummyPreviousReview);
        expect(reviewInfo.incrementalChangeset).toBe(dummyIncrementalChangeset);
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([["commits"]] as const);
        expect(reviewInfo.failures[0]?.message).toContain("Server Error");
      }),
    );

    it.effect("取得している間にPRが更新されてコミット一覧が食い違えばcommitsを失う", () =>
      Effect.gen(function* () {
        mockedGetPrCommitLog.mockReturnValue(
          Effect.fail(new PrUpdatedDuringCollection({ expected: dummyRevision } as const)),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        expect(reviewInfo.failures).toEqual([
          {
            keys: ["commits"],
            message: (
              [
                "PrUpdatedDuringCollection: " +
                  "the pull request was updated while collecting the review information",
                `expected: base ${dummyRevision.baseSha}, head ${dummyRevision.headSha}`,
              ] as const
            ).join("\n"),
          },
        ] as const);
      }),
    );

    it.effect("GitHub出力でPRのコミットを確定できなければ差分とコミットログも取得しない", () =>
      Effect.gen(function* () {
        mockedGetPrRevision.mockReturnValue(Effect.fail(tryPromiseFailure("Server Error")));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo).not.toHaveProperty("diff");
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo).not.toHaveProperty("headCommitId");
        expect(reviewInfo.conversation).toBe(dummyConversation);
        // 投稿先のコミットが分からないので、差分を取得しても投稿できず、増分の判定もできません。
        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedGetPrDiff).not.toHaveBeenCalled();
        expect(mockedGetPrCommitLog).not.toHaveBeenCalled();
        expect(mockedGetIncremental).not.toHaveBeenCalled();
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([
          ["patch", "commits", "changesetMetadata"],
        ] as const);
        expect(reviewInfo.failures[0]?.message).toContain("Server Error");
      }),
    );

    it.effect("ローカル出力でコミットログの取得に失敗した場合はcommitsだけを失う", () =>
      Effect.gen(function* () {
        mockedGetLocalCommitLog.mockReturnValue(
          Effect.fail(
            systemError({
              _tag: "Unknown",
              module: "ChildProcess",
              method: "string",
              description: "git log failed",
            } as const),
          ),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([["commits"]] as const);
        expect(reviewInfo.failures[0]?.message).toContain("git log failed");
      }),
    );

    it.effect("conversationの取得に失敗すると前回のレビューと増分の判定も省く", () =>
      Effect.gen(function* () {
        mockedGetConversation.mockReturnValue(
          Effect.fail(
            new FakeConversationError({
              detail: "GraphQL response missing connection: reviews",
            } as const),
          ),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff.text);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo.headCommitId).toBe(dummyRevision.headSha);
        expect(reviewInfo).not.toHaveProperty("conversation");
        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedPickPrevious).not.toHaveBeenCalled();
        expect(mockedGetIncremental).not.toHaveBeenCalled();
        expect(reviewInfo.failures).toEqual([
          {
            keys: ["conversation"],
            message: "FakeConversationError: GraphQL response missing connection: reviews",
          },
        ] as const);
      }),
    );

    it.effect("全ての取得に失敗してもcontextと失敗の一覧を返す", () =>
      Effect.gen(function* () {
        mockedGetPrDiff.mockReturnValue(Effect.fail(diffUnavailable("diff failed")));
        mockedGetPrCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("commits failed")));
        mockedGetConversation.mockReturnValue(
          Effect.fail(new FakeConversationError({ detail: "conversation failed" } as const)),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.context).toBe(githubContext);
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([
          ["patch"],
          ["commits"],
          ["conversation"],
        ] as const);
      }),
    );
  });
});
