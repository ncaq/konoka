import { it } from "@effect/vitest";
import { Cause, Data, Effect, Option, Schema } from "effect";
import type { Octokit } from "octokit";
import { beforeEach, describe, expect, vi } from "vitest";
import { getCommitLog, getDiff } from "../src/changeset";
import type { GitHubOutputContext, LocalOutputContext } from "../src/context-type";
import { getConversation } from "../src/conversation";
import { getIncrementalChangeset, IncrementalChangesetSchema } from "../src/incremental-changeset";
import { pickPreviousKyoseiReview, PreviousReviewSchema } from "../src/previous-review";
import { getReviewInfo } from "../src/review-info";
import { fakeChildProcessSpawner } from "./fake-command";

vi.mock("../src/changeset", () => ({
  getDiff: vi.fn(),
  getCommitLog: vi.fn(),
}));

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

const mockedGetDiff = vi.mocked(getDiff);
const mockedGetCommitLog = vi.mocked(getCommitLog);
const mockedGetConversation = vi.mocked(getConversation);
const mockedPickPrevious = vi.mocked(pickPreviousKyoseiReview);
const mockedGetIncremental = vi.mocked(getIncrementalChangeset);

const dummyOctokit = {} as Octokit;
const dummyDiff = "diff";
const dummyCommitLog = { log: "log" };
const dummyCommitLogWithHead = {
  log: "log",
  headCommitId: "feedfacefeedfacefeedfacefeedfacefeedface",
};
const dummyConversation = {
  title: "PR",
  body: "",
  author: "user",
  url: "https://github.com/test/repo/pull/1",
  comments: [],
  reviews: [],
  reviewThreads: [],
};

const dummyPreviousReview = Schema.decodeUnknownSync(PreviousReviewSchema)({
  reviewId: "R1",
  event: "APPROVED",
  submittedAt: "2026-04-01T00:00:00Z",
  metadata: {
    commit: "abcdef1abcdef1abcdef1abcdef1abcdef1abcd1",
    pr: 1,
    kyoseiVersion: "3.3.0",
    kyoseiActionVersion: "unknown",
    claudeCodeVersion: "unknown",
    model: "claude-opus-4-7",
    execution: "Claude Code CLI" as const,
  },
});
const dummyIncrementalChangeset = Schema.decodeUnknownSync(IncrementalChangesetSchema)({
  baseSha: "abcdef1abcdef1abcdef1abcdef1abcdef1abcd1",
  headSha: "feedfacefeedfacefeedfacefeedfacefeedface",
  baseTreeSha: "aaa0000000000000000000000000000000000000",
  headTreeSha: "aaa0000000000000000000000000000000000000",
  status: "tree-identical",
});

const githubContext: GitHubOutputContext = {
  output: "github",
  host: "github.com",
  pr: { owner: "test", repo: "repo", prNumber: 1 },
};

const localContextWithPr: LocalOutputContext = {
  output: "local",
  pr: { owner: "test", repo: "repo", prNumber: 1 },
  baseBranch: "master",
  remoteName: "origin",
};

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

const noCommandLayer = fakeChildProcessSpawner(() =>
  Effect.die(new Error("ChildProcessSpawner should not be invoked")),
);

describe("getReviewInfo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetDiff.mockReturnValue(Effect.succeed(dummyDiff));
    mockedGetCommitLog.mockReturnValue(Effect.succeed(dummyCommitLog));
    mockedGetConversation.mockReturnValue(Effect.succeed(dummyConversation));
    mockedPickPrevious.mockReturnValue(Option.none());
    mockedGetIncremental.mockReturnValue(Effect.succeed(dummyIncrementalChangeset));
  });

  it.layer(noCommandLayer)((it) => {
    it.effect("PRが特定できている場合は差分とコミットログとconversationを取得する", () =>
      Effect.gen(function* () {
        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo.context).toBe(localContextWithPr);
        expect(reviewInfo.diff).toBe(dummyDiff);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo.conversation).toBe(dummyConversation);
        expect(reviewInfo.failures).toEqual([]);
        expect(mockedGetDiff).toHaveBeenCalledWith(dummyOctokit, localContextWithPr);
        expect(mockedGetCommitLog).toHaveBeenCalledWith(dummyOctokit, localContextWithPr);
        expect(mockedGetConversation).toHaveBeenCalledWith(dummyOctokit, localContextWithPr.pr);
      }),
    );

    it.effect("PRが特定できていない場合はconversationを取得せず含まない", () =>
      Effect.gen(function* () {
        const context = {
          output: "local" as const,
          baseBranch: "master",
        };

        const reviewInfo = yield* getReviewInfo(dummyOctokit, context);

        expect(reviewInfo.context).toBe(context);
        expect(reviewInfo.diff).toBe(dummyDiff);
        expect(reviewInfo.commitLog).toBe(dummyCommitLog);
        expect(reviewInfo).not.toHaveProperty("conversation");
        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(reviewInfo.failures).toEqual([]);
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

    it.effect("previousReviewが取れてheadCommitIdもあればincrementalChangesetも返す", () =>
      Effect.gen(function* () {
        mockedGetCommitLog.mockReturnValue(Effect.succeed(dummyCommitLogWithHead));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.previousReview).toBe(dummyPreviousReview);
        expect(reviewInfo.incrementalChangeset).toBe(dummyIncrementalChangeset);
        expect(mockedGetIncremental).toHaveBeenCalledWith(
          dummyOctokit,
          githubContext.pr,
          dummyPreviousReview.metadata.commit,
          dummyCommitLogWithHead.headCommitId,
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
        mockedGetCommitLog.mockReturnValue(Effect.succeed(dummyCommitLogWithHead));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedGetIncremental).not.toHaveBeenCalled();
      }),
    );

    it.effect("差分の取得に失敗しても残りの情報を返し、失敗の原因を含めて記録する", () =>
      Effect.gen(function* () {
        mockedGetDiff.mockReturnValue(Effect.fail(tryPromiseFailure(tooLargeDiffMessage)));
        mockedGetCommitLog.mockReturnValue(Effect.succeed(dummyCommitLogWithHead));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo).not.toHaveProperty("diff");
        expect(reviewInfo.commitLog).toBe(dummyCommitLogWithHead);
        expect(reviewInfo.conversation).toBe(dummyConversation);
        expect(reviewInfo.previousReview).toBe(dummyPreviousReview);
        expect(reviewInfo.incrementalChangeset).toBe(dummyIncrementalChangeset);
        expect(reviewInfo.failures).toEqual([
          {
            keys: ["patch"],
            message: [
              "UnknownError: An error occurred in Effect.tryPromise",
              `Caused by: HttpError: ${tooLargeDiffMessage}`,
            ].join("\n"),
          },
        ]);
      }),
    );

    it.effect("GitHub出力でコミット一覧の取得に失敗するとchangesetMetadataも失う", () =>
      Effect.gen(function* () {
        mockedGetCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("Server Error")));
        mockedPickPrevious.mockReturnValue(Option.some(dummyPreviousReview));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff);
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo.conversation).toBe(dummyConversation);
        // headCommitIdが無いので増分の判定はできません。
        expect(reviewInfo).not.toHaveProperty("previousReview");
        expect(reviewInfo).not.toHaveProperty("incrementalChangeset");
        expect(mockedGetIncremental).not.toHaveBeenCalled();
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([
          ["commits", "changesetMetadata"],
        ]);
        expect(reviewInfo.failures[0]?.message).toContain("Server Error");
      }),
    );

    it.effect("ローカル出力でコミットログの取得に失敗した場合はcommitsだけを失う", () =>
      Effect.gen(function* () {
        mockedGetCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("git log failed")));

        const reviewInfo = yield* getReviewInfo(dummyOctokit, localContextWithPr);

        expect(reviewInfo.diff).toBe(dummyDiff);
        expect(reviewInfo).not.toHaveProperty("commitLog");
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([["commits"]]);
        expect(reviewInfo.failures[0]?.message).toContain("git log failed");
      }),
    );

    it.effect("conversationの取得に失敗すると前回のレビューと増分の判定も省く", () =>
      Effect.gen(function* () {
        mockedGetCommitLog.mockReturnValue(Effect.succeed(dummyCommitLogWithHead));
        mockedGetConversation.mockReturnValue(
          Effect.fail(
            new FakeConversationError({ detail: "GraphQL response missing connection: reviews" }),
          ),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.diff).toBe(dummyDiff);
        expect(reviewInfo.commitLog).toBe(dummyCommitLogWithHead);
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
        ]);
      }),
    );

    it.effect("全ての取得に失敗してもcontextと失敗の一覧を返す", () =>
      Effect.gen(function* () {
        mockedGetDiff.mockReturnValue(Effect.fail(tryPromiseFailure("diff failed")));
        mockedGetCommitLog.mockReturnValue(Effect.fail(tryPromiseFailure("commits failed")));
        mockedGetConversation.mockReturnValue(
          Effect.fail(new FakeConversationError({ detail: "conversation failed" })),
        );

        const reviewInfo = yield* getReviewInfo(dummyOctokit, githubContext);

        expect(reviewInfo.context).toBe(githubContext);
        expect(reviewInfo.failures.map((failure) => failure.keys)).toEqual([
          ["patch"],
          ["commits", "changesetMetadata"],
          ["conversation"],
        ]);
      }),
    );
  });
});
