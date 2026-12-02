import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Schema, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import { runReplyAndResolve } from "../src/reply-cli";

const validSubmission = {
  owner: "ncaq",
  repo: "konoka",
  prNumber: 42,
  threadReplies: [{ threadId: "PRRT_1", body: "reply 1", resolve: false }],
} as const;

const matchingContext = {
  pr: { owner: "ncaq", repo: "konoka", prNumber: 42 },
  host: "github.com",
} as const;

/** カレントブランチからPRを特定した場合のホスト情報を持たないコンテキスト。投稿先検証の対象になります。 */
const localContextWithPr = {
  pr: { owner: "ncaq", repo: "konoka", prNumber: 42 },
} as const;

const localContextWithoutPr = {} as const;

interface SubmissionFiles {
  readonly submissionPath: string;
  readonly respondInfoPath: string;
}

/** 投稿JSONと、`context`だけを持つrespond-info.jsonを書き出します。 */
function writeInputFiles(
  submission: unknown,
  context: unknown,
): Effect.Effect<SubmissionFiles, PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const submissionPath = `${dir}/reply-submission.json`;
    const respondInfoPath = `${dir}/respond-info.json`;
    yield* fs.writeFileString(submissionPath, JSON.stringify(submission));
    yield* fs.writeFileString(respondInfoPath, JSON.stringify({ context }));
    return { submissionPath, respondInfoPath };
  });
}

/** 呼ばれたらテストを失敗させるOctokit生成Effect。dry-run経路の検証に使います。 */
const octokitMustNotBeUsed = Effect.die("octokit must not be created in dry-run");

/** graphql呼び出しが常に失敗するOctokitモックを作ります。 */
function makeFailingOctokit(): Octokit {
  const graphql = vi.fn().mockImplementation(() => Promise.reject(new Error("boom")));
  return { graphql, rest: { issues: {} } } as unknown as Octokit;
}

describe("runReplyAndResolve", () => {
  it.effect("dry-runは投稿せずに検証済みデータを出力する", () =>
    Effect.gen(function* () {
      const files = yield* writeInputFiles(validSubmission, matchingContext);
      const outcome = yield* runReplyAndResolve({
        ...files,
        dryRun: true,
        makeOctokit: octokitMustNotBeUsed,
      });
      expect(outcome.partialFailure).toBe(false);
      expect(JSON.parse(outcome.output)).toEqual({
        dryRun: true,
        submission: validSubmission,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("スキーマに合わないJSONファイルはSchemaErrorで失敗する", () =>
    Effect.gen(function* () {
      const files = yield* writeInputFiles({ owner: "ncaq" }, matchingContext);
      const error = yield* runReplyAndResolve({
        ...files,
        dryRun: true,
        makeOctokit: octokitMustNotBeUsed,
      }).pipe(Effect.flip);
      expect(Schema.isSchemaError(error)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("存在しないファイルパスは失敗する", () =>
    Effect.gen(function* () {
      const error = yield* runReplyAndResolve({
        submissionPath: "/nonexistent/reply-submission.json",
        respondInfoPath: "/nonexistent/respond-info.json",
        dryRun: true,
        makeOctokit: octokitMustNotBeUsed,
      }).pipe(Effect.flip);
      expect(error).toBeDefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("投稿先がcontextのPRと一致しない場合は投稿せずに失敗する", () =>
    Effect.gen(function* () {
      const files = yield* writeInputFiles(
        { ...validSubmission, repo: "another-repo" },
        matchingContext,
      );
      const error = yield* runReplyAndResolve({
        ...files,
        dryRun: false,
        makeOctokit: octokitMustNotBeUsed,
      }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "SubmissionTargetMismatch" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("PRのないローカルコンテキストへの投稿は失敗する", () =>
    Effect.gen(function* () {
      const files = yield* writeInputFiles(validSubmission, localContextWithoutPr);
      const error = yield* runReplyAndResolve({
        ...files,
        dryRun: false,
        makeOctokit: octokitMustNotBeUsed,
      }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ContextWithoutPr" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("投稿に成功するとpartialFailureはfalseで結果JSONを出力する", () =>
    Effect.gen(function* () {
      const graphql = vi.fn().mockResolvedValue({
        addPullRequestReviewThreadReply: {
          comment: { id: "c1", url: "https://github.com/ncaq/konoka/pull/42#discussion_r1" },
        },
      });
      const octokit = { graphql, rest: { issues: {} } } as unknown as Octokit;
      // 引数省略でPRが特定できたローカルコンテキストでも投稿できることの検証を兼ねます。
      const files = yield* writeInputFiles(validSubmission, localContextWithPr);
      const outcome = yield* runReplyAndResolve({
        ...files,
        dryRun: false,
        makeOctokit: Effect.succeed(octokit),
      });
      expect(outcome.partialFailure).toBe(false);
      const result = JSON.parse(outcome.output) as { succeeded: unknown[]; failed: unknown[] };
      expect(result.succeeded).toHaveLength(1);
      expect(result.failed).toHaveLength(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("一部の投稿が失敗するとpartialFailureがtrueになる", () =>
    Effect.gen(function* () {
      const octokit = makeFailingOctokit();
      const files = yield* writeInputFiles(validSubmission, matchingContext);
      const outcome = yield* runReplyAndResolve({
        ...files,
        dryRun: false,
        makeOctokit: Effect.succeed(octokit),
      });
      expect(outcome.partialFailure).toBe(true);
      const result = JSON.parse(outcome.output) as { failed: { threadId: string }[] };
      expect(result.failed[0]?.threadId).toBe("PRRT_1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
