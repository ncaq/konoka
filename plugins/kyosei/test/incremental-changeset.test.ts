import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import type { PrIdentifier } from "../src/context-type";
import { getIncrementalChangeset } from "../src/incremental-changeset";

const target = {
  owner: "test-owner",
  repo: "test-repo",
  prNumber: 42,
} as const satisfies PrIdentifier;
const baseSha = "abcdef1abcdef1abcdef1abcdef1abcdef1abcd";
const headSha = "1234567123456712345671234567123456712345";

function buildOctokit(overrides: {
  baseTreeSha?: string;
  headTreeSha?: string;
  failGetCommit?: boolean;
}): Octokit {
  const treeBySha: Record<string, string | undefined> = {
    [baseSha]: overrides.baseTreeSha,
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
  // 比較APIの結果は判定に使わないので、呼ばれたら失敗させて気付けるようにします。
  const compareCommits = vi.fn(() => Promise.reject(new Error("compareCommits must not be used")));
  return {
    rest: {
      git: { getCommit },
      repos: { compareCommits },
    },
  } as unknown as Octokit;
}

describe("getIncrementalChangeset", () => {
  it.effect("tree SHA一致なら tree-identical", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        baseTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, baseSha, headSha);

      expect(result).toEqual({
        baseSha,
        headSha,
        baseTreeSha: "aaa0000000000000000000000000000000000000",
        headTreeSha: "aaa0000000000000000000000000000000000000",
        status: "tree-identical",
      });
    }),
  );

  it.effect("tree SHAが異なれば diff-present", () =>
    Effect.gen(function* () {
      // 名前の変更や実行権限の変更やバイナリの差し替えのように変更行数が0の変更や、
      // 前回のコミットより前の状態へ戻す変更も、ツリーが変わるので通常のレビューに倒します。
      const octokit = buildOctokit({
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      const result = yield* getIncrementalChangeset(octokit, target, baseSha, headSha);

      expect(result).toEqual({
        baseSha,
        headSha,
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        status: "diff-present",
      });
    }),
  );

  it.effect("比較APIを使わずに判定する", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
      });

      yield* getIncrementalChangeset(octokit, target, baseSha, headSha);

      expect(octokit.rest.repos.compareCommits).not.toHaveBeenCalled();
      expect(octokit.rest.git.getCommit).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("getCommitが失敗したら lookup-failed", () =>
    Effect.gen(function* () {
      const octokit = buildOctokit({
        baseTreeSha: "bbb1000000000000000000000000000000000000",
        headTreeSha: "ccc2000000000000000000000000000000000000",
        failGetCommit: true,
      });

      const result = yield* getIncrementalChangeset(octokit, target, baseSha, headSha);

      expect(result).toEqual({ baseSha, headSha, status: "lookup-failed" });
    }),
  );
});
