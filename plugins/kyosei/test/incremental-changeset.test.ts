import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import type { PrRevision } from "../src/changeset";
import type { PrIdentifier } from "../src/context-type";
import { getIncrementalChangeset } from "../src/incremental-changeset";

const target = {
  owner: "test-owner",
  repo: "test-repo",
  prNumber: 42,
} as const satisfies PrIdentifier;
/** PRの現在のbaseのコミット。 */
const prBaseSha = "ba5eba11ba5eba11ba5eba11ba5eba11ba5eba11";
/** 前回レビューしたコミット。 */
const reviewedSha = "abcdef1abcdef1abcdef1abcdef1abcdef1abcd";
const headSha = "1234567123456712345671234567123456712345";
const revision = { baseSha: prBaseSha, headSha } as const satisfies PrRevision;

const reviewedBasehead = `${prBaseSha}...${reviewedSha}`;
const headBasehead = `${prBaseSha}...${headSha}`;

function buildOctokit(overrides: {
  readonly reviewedTreeSha: string;
  readonly headTreeSha: string;
  readonly reviewedMergeBaseTreeSha?: string;
  readonly headMergeBaseTreeSha?: string;
  readonly failGetCommit?: boolean;
  readonly failCompare?: boolean;
}): Octokit {
  const treeBySha: Record<string, string | undefined> = {
    [reviewedSha]: overrides.reviewedTreeSha,
    [headSha]: overrides.headTreeSha,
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
  // マージベースのコミットのSHAは、前回レビューしたコミットとheadで常に別のものを返します。
  // コミットが違ってもツリーが同じなら差分は変わらないので、ツリーで比べていることを確かめるためです。
  const mergeBaseByBasehead: Record<string, { sha: string; tree: string | undefined } | undefined> =
    {
      [reviewedBasehead]: {
        sha: "0000000000000000000000000000000000000001",
        tree: overrides.reviewedMergeBaseTreeSha,
      },
      [headBasehead]: {
        sha: "0000000000000000000000000000000000000002",
        tree: overrides.headMergeBaseTreeSha,
      },
    };
  // 比較APIから使ってよいのはマージベースだけです。
  // PRのbaseとの比較以外は失敗させて、前回レビューしたコミットとheadを直接比べたら気付けるようにします。
  // 差分は常に空で返して、差分が空であることを根拠に同一と判定していたら気付けるようにします。
  const compareCommitsWithBasehead = vi.fn(({ basehead }: { basehead: string }) => {
    if (overrides.failCompare === true) {
      return Promise.reject(new Error("compareCommitsWithBasehead failed"));
    }
    const mergeBase = mergeBaseByBasehead[basehead];
    if (mergeBase?.tree == null) {
      return Promise.reject(new Error(`unexpected basehead: ${basehead}`));
    }
    return Promise.resolve({
      data: {
        merge_base_commit: { sha: mergeBase.sha, commit: { tree: { sha: mergeBase.tree } } },
        files: [],
      },
    });
  });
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
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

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

      const result = yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

      expect(result).toEqual({
        baseSha: reviewedSha,
        headSha,
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        status: "diff-present",
      });
    }),
  );

  it.effect("headのツリーが異なれば比較APIを使わずに判定する", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

      expect(octokit.rest.repos.compareCommitsWithBasehead).not.toHaveBeenCalled();
      expect(octokit.rest.git.getCommit).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("headのツリーが一致してもマージベースのツリーが異なれば diff-present", () =>
    Effect.gen(function* () {
      // baseブランチに入った変更を取り消す形で、親だけを新しいbaseに変えたコミットが当たります。
      // headのツリーは同じでも、レビューする差分には取り消しが加わっています。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "eee4000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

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

  it.effect("マージベースはPRのbaseとそれぞれのコミットを比べて調べる", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
      });

      yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

      const compare = octokit.rest.repos.compareCommitsWithBasehead;
      expect(compare).toHaveBeenCalledTimes(2);
      expect(compare).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: target.owner,
          repo: target.repo,
          basehead: reviewedBasehead,
        }),
      );
      expect(compare).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: target.owner,
          repo: target.repo,
          basehead: headBasehead,
        }),
      );
    }),
  );

  it.effect("getCommitが失敗したら lookup-failed", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        reviewedTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        failGetCommit: true,
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );

  it.effect("マージベースの取得に失敗したら lookup-failed", () =>
    Effect.gen(function* () {
      // マージベースを確かめられないまま、headのツリーが同じことだけを根拠に判定を引き継ぎません。
      const octokit = buildOctokit({
        reviewedTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        reviewedMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        headMergeBaseTreeSha: "ddd3000000000000000000000000000000000000",
        failCompare: true,
      });

      const result = yield* getIncrementalChangeset(octokit, target, reviewedSha, revision);

      expect(result).toEqual({ baseSha: reviewedSha, headSha, status: "lookup-failed" });
    }),
  );
});
