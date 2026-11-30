import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import type { PrIdentifier } from "../src/context-type";
import { type DiffEndpoints, getIncrementalChangeset } from "../src/incremental-changeset";

const target = {
  owner: "test-owner",
  repo: "test-repo",
  prNumber: 42,
} as const satisfies PrIdentifier;
/** 前回レビューしたコミット。 */
const reviewedSha = "abcdef1abcdef1abcdef1abcdef1abcdef1abcd";
/** 前回レビューした時のマージベースのコミット。 */
const reviewedMergeBaseSha = "ba5eba11ba5eba11ba5eba11ba5eba11ba5e0001";
/** 現在のheadのコミット。 */
const headSha = "1234567123456712345671234567123456712345";
/** 現在のマージベースのコミット。前回レビューした時とは別のコミットです。 */
const headMergeBaseSha = "ba5eba11ba5eba11ba5eba11ba5eba11ba5e0002";

const reviewed = {
  mergeBaseSha: reviewedMergeBaseSha,
  headSha: reviewedSha,
} as const satisfies DiffEndpoints;
const current = {
  mergeBaseSha: headMergeBaseSha,
  headSha,
} as const satisfies DiffEndpoints;

function buildOctokit(overrides: {
  readonly reviewedTreeSha: string;
  readonly headTreeSha: string;
  readonly reviewedMergeBaseTreeSha?: string;
  readonly headMergeBaseTreeSha?: string;
  readonly failGetCommit?: boolean;
}): Octokit {
  const treeBySha: Record<string, string | undefined> = {
    [reviewedSha]: overrides.reviewedTreeSha,
    [headSha]: overrides.headTreeSha,
    [reviewedMergeBaseSha]: overrides.reviewedMergeBaseTreeSha,
    [headMergeBaseSha]: overrides.headMergeBaseTreeSha,
  };
  const getCommit = vi.fn(({ commit_sha }: { commit_sha: string }) => {
    if (overrides.failGetCommit === true) {
      return Promise.reject(new Error("getCommit failed"));
    }
    const sha = treeBySha[commit_sha];
    if (sha == null) {
      return Promise.reject(new Error(`unknown sha: ${commit_sha}`));
    }
    return Promise.resolve({ data: { tree: { sha } } });
  });
  // 比較APIの結果は判定に使わないので、呼ばれたら失敗させて気付けるようにします。
  const compareCommitsWithBasehead = vi.fn(() =>
    Promise.reject(new Error("compareCommitsWithBasehead must not be used")),
  );
  return {
    rest: {
      git: { getCommit },
      repos: { compareCommitsWithBasehead },
    },
  } as unknown as Octokit;
}

describe("getIncrementalChangeset", () => {
  it.effect("headのツリーもマージベースのツリーも一致するなら tree-identical", () =>
    Effect.gen(function* () {
      // マージベースのコミットが違っても、ツリーが同じなら差分は変わりません。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(result).toEqual({
        baseSha: reviewedSha,
        headSha,
        baseTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        baseMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        status: "tree-identical",
      });
    }),
  );

  it.effect("headのツリーが異なれば diff-present", () =>
    Effect.gen(function* () {
      // 名前の変更や実行権限の変更やバイナリの差し替えのように変更行数が0の変更や、
      // 前回のコミットより前の状態へ戻す変更も、ツリーが変わるので通常のレビューに倒します。
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(result).toEqual({
        baseSha: reviewedSha,
        headSha,
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        status: "diff-present",
      });
    }),
  );

  it.effect("headのツリーが異なればマージベースを調べずに判定する", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(octokit.rest.git.getCommit).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("比較APIを使わずに判定する", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(octokit.rest.repos.compareCommitsWithBasehead).not.toHaveBeenCalled();
      expect(octokit.rest.git.getCommit).toHaveBeenCalledTimes(4);
    }),
  );

  it.effect("headのツリーが一致してもマージベースのツリーが異なれば diff-present", () =>
    Effect.gen(function* () {
      // 親だけを新しいbaseに変えたコミットや、PRのbaseの付け替えが当たります。
      // headのツリーは同じでも、差分の起点が変わっているので、レビューする差分は変わっています。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "eee4000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(result).toEqual({
        baseSha: reviewedSha,
        headSha,
        baseTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        baseMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "eee4000000000000000000000000000000000000",
        status: "diff-present",
      });
    }),
  );

  it.effect("headのコミットが同じでもマージベースのツリーが異なれば diff-present", () =>
    Effect.gen(function* () {
      // headを変えないままPRのbaseを付け替えた場合が当たります。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "eee4000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, {
        mergeBaseSha: headMergeBaseSha,
        headSha: reviewedSha,
      });

      expect(result.status).toBe("diff-present");
    }),
  );

  it.effect("前回のレビューがマージベースを記録していなければ lookup-failed", () =>
    Effect.gen(function* () {
      // 差分の起点が変わっていないことを確かめられないまま、
      // headのツリーが同じことだけを根拠に判定を引き継ぎません。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(
        octokit,
        target,
        { headSha: reviewedSha },
        current,
      );

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );

  it.effect("現在のマージベースが分からなければ lookup-failed", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, { headSha });

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );

  it.effect("マージベースが分からなくてもheadのツリーが異なれば diff-present", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(
        octokit,
        target,
        { headSha: reviewedSha },
        { headSha },
      );

      expect(result.status).toBe("diff-present");
    }),
  );

  it.effect("getCommitが失敗したら lookup-failed", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        failGetCommit: true,
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );

  it.effect("マージベースのコミットを取得できなければ lookup-failed", () =>
    Effect.gen(function* () {
      // 前回レビューした時のマージベースがforce pushで消えた場合などが当たります。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewed, current);

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );
});
