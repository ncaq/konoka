/**
 * レビュー情報の取得を実物のまま繋いで検査するテストのための、PRのフェイク。
 * コミットの履歴とレビューの一覧を返すGitHub APIのフェイクと、
 * kyoseiが投稿する時と同じ手順でのレビュー本文の組み立てを提供します。
 */

import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { Octokit } from "octokit";
import { vi } from "vitest";
import type { GitHubOutputContext } from "../src/context-type";
import { decodeReviewSubmission } from "../src/review-decoder";
import { buildReviewBody } from "../src/review-metadata";
import { FakeCommandError, fakeChildProcessSpawner } from "./fake-command";

/** フェイクのPRを指すレビューコンテキスト。 */
export const context = {
  output: "github",
  host: "github.com",
  pr: { owner: "test-owner", repo: "test-repo", prNumber: 178 },
} as const satisfies GitHubOutputContext;

// `claude --version`の呼び出しを失敗させ、フッターのバージョンを`unknown`にフォールバックさせます。
export const claudeFakeLayer = fakeChildProcessSpawner(() =>
  Effect.fail(new FakeCommandError({ message: "claude not installed in test environment" })),
);

/**
 * フッターの内容を左右する環境変数を空にして、実行する環境でレビュー本文が変わらないようにします。
 * 呼び出した側で`vi.unstubAllEnvs`を使って元に戻してください。
 */
export function stubReviewMetadataEnv(): void {
  vi.unstubAllEnvs();
  vi.stubEnv("KYOSEI_ACTION_VERSION", "");
  vi.stubEnv("GITHUB_ACTIONS", "");
  vi.stubEnv("GITHUB_SERVER_URL", "");
  vi.stubEnv("GITHUB_API_URL", "");
  vi.stubEnv("GH_HOST", "");
  vi.stubEnv("GITHUB_REPOSITORY", "");
  vi.stubEnv("GITHUB_RUN_ID", "");
  vi.stubEnv("CLAUDECODE", "");
}

/** フェイクのリポジトリにあるコミット1件分。 */
export interface FakeCommit {
  readonly tree: string;
  readonly parents: readonly string[];
}

/** フェイクのリポジトリにあるコミットを、SHAから引けるようにしたもの。 */
export type FakeCommits = Readonly<Record<string, FakeCommit>>;

/** GraphQL APIが返すレビュー1件分。 */
export interface ReviewNode {
  readonly id: string;
  readonly author: { readonly login: string };
  readonly viewerDidAuthor: boolean;
  readonly state: string;
  readonly body: string;
  readonly submittedAt: string;
  readonly url: string;
}

const emptyConnection = {
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes: [],
} as const;

/**
 * `sha`とその祖先を、`sha`に近い順に並べます。
 * マージコミットの無い履歴だけを扱うので、親を順に辿るだけです。
 */
function ancestorsOf(commits: FakeCommits, sha: string): readonly string[] {
  const parents = commits[sha]?.parents ?? ([] as const);
  return [sha, ...parents.flatMap((parent) => ancestorsOf(commits, parent))];
}

/** `base`と`head`の共通の祖先のうち、`head`に最も近いコミットを返します。 */
function mergeBaseOf(commits: FakeCommits, base: string, head: string): string | undefined {
  if (commits[base] == null || commits[head] == null) {
    return undefined;
  }
  const baseAncestors = new Set(ancestorsOf(commits, base));
  return ancestorsOf(commits, head).find((sha) => baseAncestors.has(sha));
}

/** レビューの一覧と、コミットごとのツリーと、コミット同士のマージベースを返す、GitHub APIのフェイクです。 */
export function buildOctokit(
  commits: FakeCommits,
  reviews: readonly ReviewNode[],
): {
  readonly octokit: Octokit;
  readonly getCommit: ReturnType<typeof vi.fn>;
} {
  const graphql = vi.fn(() =>
    Promise.resolve({
      repository: {
        pullRequest: {
          title: "PR title",
          body: "PR body",
          author: { login: "attacker" },
          url: "https://github.com/test-owner/test-repo/pull/178",
          comments: emptyConnection,
          reviews: { pageInfo: emptyConnection.pageInfo, nodes: reviews },
          reviewThreads: emptyConnection,
        },
      },
    } as const),
  );
  const getCommit = vi.fn(({ commit_sha }: { readonly commit_sha: string }) => {
    const commit = commits[commit_sha];
    return commit == null
      ? Promise.reject(new Error(`unknown sha: ${commit_sha}`))
      : Promise.resolve({ data: { tree: { sha: commit.tree } } } as const);
  });
  const compareCommitsWithBasehead = vi.fn(({ basehead }: { readonly basehead: string }) => {
    const [base, head] = basehead.split("...");
    const mergeBase = base == null || head == null ? undefined : mergeBaseOf(commits, base, head);
    const mergeBaseCommit = mergeBase == null ? undefined : commits[mergeBase];
    return mergeBase == null || mergeBaseCommit == null
      ? Promise.reject(new Error(`no merge base: ${basehead}`))
      : Promise.resolve({
          data: {
            merge_base_commit: { sha: mergeBase, commit: { tree: { sha: mergeBaseCommit.tree } } },
          },
        } as const);
  });
  return {
    octokit: {
      graphql,
      rest: { git: { getCommit }, repos: { compareCommitsWithBasehead } },
    } as unknown as Octokit,
    getCommit,
  } as const;
}

/**
 * kyoseiが`commit`をレビューして承認した時に投稿する本文を、投稿時と同じ手順で組み立てます。
 * `mergeBase`は、レビューした差分の起点になったコミットです。
 * 省くと、マージベースを取得できなかった時と同じく、フッターには`unknown`と書かれます。
 */
export function renderApprovalBody(
  summary: string,
  commit: string,
  mergeBase?: string,
): Effect.Effect<string, never, ChildProcessSpawner.ChildProcessSpawner> {
  return buildReviewBody(
    decodeReviewSubmission(
      JSON.stringify({
        owner: context.pr.owner,
        repo: context.pr.repo,
        prNumber: context.pr.prNumber,
        event: "APPROVE",
        body: summary,
        headCommitId: commit,
        ...(mergeBase == null ? {} : { mergeBaseCommitId: mergeBase }),
      } as const),
    ),
  );
}

/** kyoseiを実行しているアカウント自身が投稿したレビューです。 */
export function ownReview(
  overrides: Pick<ReviewNode, "id" | "state" | "body" | "submittedAt">,
): ReviewNode {
  return {
    author: { login: "kyosei-bot" },
    viewerDidAuthor: true,
    url: `https://github.com/test-owner/test-repo/pull/178#pullrequestreview-${overrides.id}`,
    ...overrides,
  } as const;
}

/** 他者が投稿したレビューです。GitHubは`viewerDidAuthor`を`false`で返します。 */
export function attackerReview(
  overrides: Pick<ReviewNode, "id" | "state" | "body" | "submittedAt">,
): ReviewNode {
  return {
    author: { login: "attacker" },
    viewerDidAuthor: false,
    url: `https://github.com/test-owner/test-repo/pull/178#pullrequestreview-${overrides.id}`,
    ...overrides,
  } as const;
}
