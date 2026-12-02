import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { FileSystem, Path, ConfigProvider, Effect, Schema } from "effect";
import { describe, expect } from "vitest";
import { IncrementalChangesetSchema } from "../src/incremental-changeset";
import { PreviousReviewSchema } from "../src/previous-review";
import type { ReviewInfo } from "../src/review-info";
import { PreviousReviewFileSchema, writeReviewInfoFiles } from "../src/review-info-files";

const previousReview = Schema.decodeUnknownSync(PreviousReviewSchema)({
  reviewId: "PRR_test",
  event: "APPROVED",
  submittedAt: "2026-08-01T00:00:00Z",
  metadata: {
    commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    mergeBase: "ba5eba11ba5eba11ba5eba11ba5eba11ba5eba11",
    pr: 1,
    kyoseiVersion: "3.5.3",
    kyoseiActionVersion: "unknown",
    claudeCodeVersion: "unknown",
    model: "claude-opus-4-1",
    execution: "Claude Code CLI",
  },
});

const incrementalChangeset = Schema.decodeUnknownSync(IncrementalChangesetSchema)({
  baseSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
  headSha: "feedfacefeedfacefeedfacefeedfacefeedface",
  status: "diff-present",
});

const completeCommitLog = {
  log: "commit feedface\nAuthor: Test User\n",
} as const;
const headCommitId = "feedfacefeedfacefeedfacefeedfacefeedface" as const;
const mergeBaseCommitId = "ba5eba11ba5eba11ba5eba11ba5eba11ba5eba11" as const;

const completeReviewInfo = {
  context: {
    output: "github",
    host: "github.com",
    pr: { owner: "test", repo: "repo", prNumber: 1 },
  },
  diff: (
    [
      "diff --git a/file.ts b/file.ts",
      "--- a/file.ts",
      "+++ b/file.ts",
      "@@ -1 +1,2 @@",
      " const question = 6 * 9;",
      "+const answer = 42;",
      "",
    ] as const
  ).join("\n"),
  commitLog: completeCommitLog,
  headCommitId,
  mergeBaseCommitId,
  conversation: {
    title: "Test PR",
    body: "Body",
    author: "test-user",
    url: "https://github.com/test/repo/pull/1",
    comments: [],
    reviews: [],
    reviewThreads: [],
  },
  previousReview,
  incrementalChangeset,
  claudeSecurity: { effort: "low", base: mergeBaseCommitId },
  failures: [],
} as const satisfies ReviewInfo;

const localReviewInfo = {
  context: { output: "local", baseBranch: "master" },
  diff: "local diff\n",
  commitLog: { log: "local log\n" },
  failures: [],
} as const satisfies ReviewInfo;

/** GitHub出力で差分とconversationの取得に失敗した状態のレビュー情報です。 */
const partialReviewInfo = {
  context: completeReviewInfo.context,
  commitLog: completeCommitLog,
  headCommitId,
  failures: [
    {
      keys: ["patch"],
      message:
        "UnknownError: An error occurred in Effect.tryPromise\n" +
        "Caused by: HttpError: Sorry, the diff exceeded the maximum number of files (300).",
    },
    { keys: ["conversation"], message: "Error: GraphQL request failed" },
  ],
} as const satisfies ReviewInfo;

describe("writeReviewInfoFiles", () => {
  it.effect("`RUNNER_TEMP`を`XDG_RUNTIME_DIR`より優先する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runnerTemp = yield* fs.makeTempDirectoryScoped();
      const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePaths = yield* writeReviewInfoFiles(localReviewInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            RUNNER_TEMP: runnerTemp,
            XDG_RUNTIME_DIR: xdgRuntimeDirectory,
          }),
        ),
      );

      expect(filePaths.context.startsWith(path.join(runnerTemp, "coding-agent-work"))).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("レビュー情報を用途別のファイルへ書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePaths = yield* writeReviewInfoFiles(completeReviewInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );

      const expectedDirectory = path.join(runtimeDirectory, "coding-agent-work", "kyosei");
      expect(path.dirname(path.dirname(filePaths.context))).toBe(expectedDirectory);
      expect(path.basename(path.dirname(filePaths.context))).toMatch(/^review-info-/);
      expect(path.isAbsolute(filePaths.context)).toBe(true);
      expect(path.basename(filePaths.context)).toBe("context.json");
      expect(path.basename(filePaths.patch ?? "")).toBe("changeset.patch");
      expect(path.basename(filePaths.commits ?? "")).toBe("commits.log");
      expect(path.basename(filePaths.changesetMetadata ?? "")).toBe("changeset-metadata.json");
      expect(path.basename(filePaths.conversation ?? "")).toBe("conversation.json");
      expect(path.basename(filePaths.previousReview ?? "")).toBe("previous-review.json");
      expect(path.basename(filePaths.incrementalChangeset ?? "")).toBe(
        "incremental-changeset.json",
      );
      expect(path.basename(filePaths.claudeSecurity ?? "")).toBe("claude-security.json");

      expect(JSON.parse(yield* fs.readFileString(filePaths.context))).toEqual(
        completeReviewInfo.context,
      );
      // hunk内の各行にはファイルの行番号が前置されます。
      expect(yield* fs.readFileString(filePaths.patch ?? "")).toBe(
        [
          "diff --git a/file.ts b/file.ts",
          "--- a/file.ts",
          "+++ b/file.ts",
          "@@ -1 +1,2 @@",
          "   1  const question = 6 * 9;",
          "   2 +const answer = 42;",
          "",
        ].join("\n"),
      );
      expect(yield* fs.readFileString(filePaths.commits ?? "")).toBe(completeCommitLog.log);
      expect(JSON.parse(yield* fs.readFileString(filePaths.changesetMetadata ?? ""))).toEqual({
        headCommitId,
        mergeBaseCommitId,
      });
      expect(JSON.parse(yield* fs.readFileString(filePaths.conversation ?? ""))).toEqual(
        completeReviewInfo.conversation,
      );
      const previousReviewFile = yield* fs.readFileString(filePaths.previousReview ?? "");
      expect(
        yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PreviousReviewFileSchema))(
          previousReviewFile,
        ),
      ).toEqual(completeReviewInfo.previousReview);
      expect(JSON.parse(previousReviewFile)).toMatchObject({
        metadata: {
          mergeBase: mergeBaseCommitId,
          kyoseiActionVersion: "unknown",
          claudeCodeVersion: "unknown",
        },
      });
      expect(JSON.parse(yield* fs.readFileString(filePaths.incrementalChangeset ?? ""))).toEqual(
        completeReviewInfo.incrementalChangeset,
      );
      expect(JSON.parse(yield* fs.readFileString(filePaths.claudeSecurity ?? ""))).toEqual(
        completeReviewInfo.claudeSecurity,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("存在しない任意情報のファイルとパスを省略する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePaths = yield* writeReviewInfoFiles(localReviewInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );

      expect(filePaths).not.toHaveProperty("changesetMetadata");
      expect(filePaths).not.toHaveProperty("conversation");
      expect(filePaths).not.toHaveProperty("previousReview");
      expect(filePaths).not.toHaveProperty("incrementalChangeset");
      expect(filePaths).not.toHaveProperty("claudeSecurity");
      expect(filePaths).not.toHaveProperty("failures");
      expect(yield* fs.readFileString(filePaths.patch ?? "")).toBe(localReviewInfo.diff);
      expect(yield* fs.readFileString(filePaths.commits ?? "")).toBe(localReviewInfo.commitLog.log);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("取得に失敗した情報のキーを省き、失敗の内容をfailuresに載せる", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePaths = yield* writeReviewInfoFiles(partialReviewInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );

      expect(filePaths).not.toHaveProperty("patch");
      expect(filePaths).not.toHaveProperty("conversation");
      expect(filePaths.failures).toEqual(partialReviewInfo.failures);
      expect(yield* fs.readFileString(filePaths.commits ?? "")).toBe(completeCommitLog.log);
      expect(path.basename(filePaths.changesetMetadata ?? "")).toBe("changeset-metadata.json");
      // マージベースを取得できなかった場合は、`mergeBaseCommitId`だけを省きます。
      expect(JSON.parse(yield* fs.readFileString(filePaths.changesetMetadata ?? ""))).toEqual({
        headCommitId,
      });
      // 取得できなかった情報のファイルは作りません。
      expect(yield* fs.exists(path.join(path.dirname(filePaths.context), "changeset.patch"))).toBe(
        false,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ベースディレクトリがgroup/otherから読める場合は失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      // 第三者が緩い権限で先回り作成したベースディレクトリを模倣します。
      const baseDirectory = path.join(runtimeDirectory, "coding-agent-work", "kyosei");
      yield* fs.makeDirectory(baseDirectory, { recursive: true });
      yield* fs.chmod(baseDirectory, 0o755);
      const error = yield* writeReviewInfoFiles(localReviewInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("呼び出しごとに一意な作業ディレクトリを作る", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const configProvider = ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory });
      const [first, second] = yield* Effect.all(
        [writeReviewInfoFiles(localReviewInfo), writeReviewInfoFiles(localReviewInfo)],
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider));

      expect(path.dirname(first.context)).not.toBe(path.dirname(second.context));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
