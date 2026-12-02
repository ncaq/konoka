import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { describe, expect } from "vitest";
import { addClaudeSecurityScan } from "../src/claude-security";
import type { GitHubOutputContext, LocalOutputContext } from "../src/context-type";
import type { ReviewInfo, ReviewInfoFailure } from "../src/review-info";
import { fakeChildProcessSpawner } from "./fake-command";

const headCommitId = "feedfacefeedfacefeedfacefeedfacefeedface" as const;
const mergeBaseCommitId = "0123456701234567012345670123456701234567" as const;
const baseTip = "ba5eba11ba5eba11ba5eba11ba5eba11ba5eba11" as const;
const mergeCommit = "abcdef1abcdef1abcdef1abcdef1abcdef1abcd1" as const;
const otherCommit = "7654321076543210765432107654321076543210" as const;

const githubContext = {
  output: "github",
  host: "github.com",
  pr: { owner: "test", repo: "repo", prNumber: 1 },
} as const satisfies GitHubOutputContext;

const localContext = {
  output: "local",
  baseBranch: "master",
  remoteName: "origin",
} as const satisfies LocalOutputContext;

const githubReviewInfo = {
  context: githubContext,
  diff: "diff",
  headCommitId,
  mergeBaseCommitId,
  failures: [],
} as const satisfies ReviewInfo;

const localReviewInfo = {
  context: localContext,
  diff: "diff",
  failures: [],
} as const satisfies ReviewInfo;

/**
 * 環境変数とコマンドを差し替えた環境を作ります。
 * `revList`はチェックアウトしているコミットを読む`git rev-list`の出力を返します。
 * 省略した場合はgitが呼ばれないことを確かめます。
 */
function environment(
  env: Readonly<Record<string, string>>,
  revList?: (args: readonly string[]) => string,
): Layer.Layer<ChildProcessSpawner.ChildProcessSpawner> {
  return Layer.mergeAll(
    ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
    fakeChildProcessSpawner((command, args) =>
      revList != null && command === "git" && args[0] === "rev-list"
        ? Effect.sync(() => revList(args))
        : Effect.die(new Error(`unexpected command: ${command} ${args.join(" ")}`)),
    ),
  );
}

/**
 * スキャンする変更を決められず、`claudeSecurity`の失敗が1件だけ加わったことを確かめます。
 * `before`は元から記録されていた失敗で、そのまま残っていることも確かめます。
 */
function expectClaudeSecurityFailure(
  reviewInfo: ReviewInfo,
  fragment: string,
  before: readonly ReviewInfoFailure[] = [],
): void {
  expect(reviewInfo).not.toHaveProperty("claudeSecurity");
  expect(reviewInfo.failures.slice(0, before.length)).toEqual(before);
  const added = reviewInfo.failures.slice(before.length);
  expect(added.map((failure) => failure.keys)).toEqual([["claudeSecurity"]]);
  expect(added[0]?.message).toContain(fragment);
}

describe("addClaudeSecurityScan", () => {
  it.effect("環境変数が無ければレビュー情報を変えずgitも呼ばない", () =>
    addClaudeSecurityScan(githubReviewInfo).pipe(
      Effect.map((reviewInfo) => {
        expect(reviewInfo).toBe(githubReviewInfo);
      }),
      Effect.provide(environment({})),
    ),
  );

  it.effect("環境変数が空白だけならスキャンしない", () =>
    addClaudeSecurityScan(githubReviewInfo).pipe(
      Effect.map((reviewInfo) => {
        expect(reviewInfo).toBe(githubReviewInfo);
      }),
      Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "  " })),
    ),
  );

  it.effect("スキャンの深さとして解釈できない値なら失敗として記録する", () =>
    addClaudeSecurityScan(githubReviewInfo).pipe(
      Effect.map((reviewInfo) => {
        expectClaudeSecurityFailure(reviewInfo, 'must be low, medium or high, but is "max"');
      }),
      Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "max" })),
    ),
  );

  it.effect("差分が無ければレビュー自体をしないのでスキャンもしない", () => {
    const { diff: _diff, ...withoutDiff } = githubReviewInfo;
    return addClaudeSecurityScan(withoutDiff).pipe(
      Effect.map((reviewInfo) => {
        expect(reviewInfo).toBe(withoutDiff);
      }),
      Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "low" })),
    );
  });

  describe("ローカル出力", () => {
    it.effect.each([
      { label: "リモートあり", context: localContext, expectedBase: "origin/master" },
      {
        label: "リモートなし",
        context: { output: "local", baseBranch: "main" } as const satisfies LocalOutputContext,
        expectedBase: "main",
      },
    ] as const)(
      "「$label」ではローカルの差分と同じ起点`$expectedBase`をbaseにする",
      ({ context, expectedBase }) =>
        addClaudeSecurityScan({ ...localReviewInfo, context }).pipe(
          Effect.map((reviewInfo) => {
            expect(reviewInfo.claudeSecurity).toEqual({ effort: "medium", base: expectedBase });
            expect(reviewInfo.failures).toEqual([]);
          }),
          Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: " medium " })),
        ),
    );
  });

  describe("GitHub出力", () => {
    it.effect("PRのheadをチェックアウトしていればマージベースをbaseにする", () =>
      addClaudeSecurityScan(githubReviewInfo).pipe(
        Effect.map((reviewInfo) => {
          expect(reviewInfo.claudeSecurity).toEqual({ effort: "high", base: mergeBaseCommitId });
          expect(reviewInfo.failures).toEqual([]);
        }),
        Effect.provide(
          environment({ KYOSEI_CLAUDE_SECURITY: "high" }, (args) => {
            expect(args).toEqual(["rev-list", "--parents", "--max-count=1", "HEAD"]);
            return `${headCommitId} ${mergeBaseCommitId}\n`;
          }),
        ),
      ),
    );

    it.effect("PRのheadをbaseへマージしたコミットならそのコミットをスキャンする", () =>
      addClaudeSecurityScan(githubReviewInfo).pipe(
        Effect.map((reviewInfo) => {
          expect(reviewInfo.claudeSecurity).toEqual({ effort: "low", commit: mergeCommit });
          expect(reviewInfo.failures).toEqual([]);
        }),
        Effect.provide(
          environment(
            { KYOSEI_CLAUDE_SECURITY: "low" },
            () => `${mergeCommit} ${baseTip} ${headCommitId}\n`,
          ),
        ),
      ),
    );

    it.effect("PRのheadのマージベースが分からなければ失敗として記録する", () => {
      const { mergeBaseCommitId: _mergeBase, ...withoutMergeBase } = githubReviewInfo;
      return addClaudeSecurityScan(withoutMergeBase).pipe(
        Effect.map((reviewInfo) => {
          expectClaudeSecurityFailure(reviewInfo, "the merge base of the pull request's head");
        }),
        Effect.provide(
          environment(
            { KYOSEI_CLAUDE_SECURITY: "low" },
            () => `${headCommitId} ${mergeBaseCommitId}\n`,
          ),
        ),
      );
    });

    it.effect.each([
      { label: "別のコミット", output: `${otherCommit} ${baseTip}\n` },
      {
        label: "headを最初の親に持つマージコミット",
        output: `${mergeCommit} ${headCommitId} ${baseTip}\n`,
      },
      { label: "親を読めない浅いクローンのコミット", output: `${mergeCommit}\n` },
    ] as const)("チェックアウトが「$label」なら失敗として記録する", ({ output }) =>
      addClaudeSecurityScan(githubReviewInfo).pipe(
        Effect.map((reviewInfo) => {
          expectClaudeSecurityFailure(
            reviewInfo,
            `is neither the pull request's head ${headCommitId}`,
          );
        }),
        Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "low" }, () => output)),
      ),
    );

    it.effect("gitがコミットを読めなければ失敗として記録し、既存の失敗も残す", () => {
      const existingFailure = { keys: ["conversation"], message: "GraphQL failed" } as const;
      return addClaudeSecurityScan({ ...githubReviewInfo, failures: [existingFailure] }).pipe(
        Effect.map((reviewInfo) => {
          expectClaudeSecurityFailure(reviewInfo, "git could not read the checked-out commit", [
            existingFailure,
          ]);
        }),
        // gitリポジトリの外では、gitは標準出力に何も書かずに失敗します。
        Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "low" }, () => "")),
      );
    });

    it.effect("PRのheadが分からなければgitを呼ばずに失敗として記録する", () => {
      const { headCommitId: _head, ...withoutHead } = githubReviewInfo;
      return addClaudeSecurityScan(withoutHead).pipe(
        Effect.map((reviewInfo) => {
          expectClaudeSecurityFailure(reviewInfo, "the pull request's head is unknown");
        }),
        Effect.provide(environment({ KYOSEI_CLAUDE_SECURITY: "low" })),
      );
    });
  });
});
