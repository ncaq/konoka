/**
 * レビュー済みのツリーを使い回して、baseブランチの修正の取り消しに判定を引き継がせる攻撃を再現するテスト。
 *
 * レビューするのは、PRのbaseとの共通の祖先からheadまでの差分です。
 * baseブランチが脆弱性を修正した後で、親を修正後のbaseにして、
 * ツリーを前回レビューしたコミットと同じにしたコミットをforce pushすると、
 * headのツリーは前回と同一のまま、差分に修正の取り消しが加わります。
 * headのツリーだけを比べるとレビューが省略されて、レビューしていない取り消しに承認が引き継がれます。
 *
 * PRのbaseの読み取り、前回のレビューの抽出、ツリーと共通の祖先の比較を実物のまま繋いで、
 * スキルが簡易レビューへ分岐する根拠になる`incrementalChangeset`を検査します。
 */

import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { getPrCommitLog, getPrDiff, getPrRevision, type PrRevision } from "../src/changeset";
import { getReviewInfo, type ReviewInfo } from "../src/review-info";
import {
  buildOctokit,
  claudeFakeLayer,
  context,
  type FakeCommits,
  ownReview,
  renderApprovalBody,
  stubReviewMetadataEnv,
} from "./fake-pull-request";

// 差分とコミットログの取得は攻撃の経路に関わらないので、PRのコミットを確定させる所から差し替えます。
vi.mock("../src/changeset", async () => {
  const actual = await vi.importActual<typeof import("../src/changeset")>("../src/changeset");
  return {
    ...actual,
    getPrRevision: vi.fn(),
    getPrDiff: vi.fn(),
    getPrCommitLog: vi.fn(),
  } as const;
});

const mockedGetPrRevision = vi.mocked(getPrRevision);
const mockedGetPrDiff = vi.mocked(getPrDiff);
const mockedGetPrCommitLog = vi.mocked(getPrCommitLog);

/** PRを作った時点のbaseブランチのコミット。脆弱性があります。 */
const vulnerableBase = "ba5e000000000000000000000000000000000001";
const vulnerableTree = "aaa0000000000000000000000000000000000000";
/** 現在のbaseブランチのコミット。脆弱性を修正しています。 */
const fixedBase = "ba5e000000000000000000000000000000000002";
const fixedTree = "bbb0000000000000000000000000000000000000";
/**
 * kyoseiがレビューして承認したコミット。
 * 脆弱性のあるbaseから分岐していて、脆弱性のあるコードには触れていないので、
 * レビューした差分には脆弱性のあるコードが現れていません。
 */
const reviewedCommit = "1111111111111111111111111111111111111111";
/** レビューしたコミットのツリー。脆弱性のあるコードがそのまま残っています。 */
const reviewedTree = "ccc0000000000000000000000000000000000000";
/** 親を修正後のbaseにして、ツリーをレビューしたコミットと同じにしたコミット。baseの修正を取り消します。 */
const revertingHead = "bad0000000000000000000000000000000000bad";
/** レビューしたコミットのコミットメッセージだけを直したコミット。親もツリーも変わりません。 */
const amendedHead = "2222222222222222222222222222222222222222";

const commits = {
  [vulnerableBase]: { tree: vulnerableTree, parents: [] },
  [fixedBase]: { tree: fixedTree, parents: [vulnerableBase] },
  [reviewedCommit]: { tree: reviewedTree, parents: [vulnerableBase] },
  [revertingHead]: { tree: reviewedTree, parents: [fixedBase] },
  [amendedHead]: { tree: reviewedTree, parents: [vulnerableBase] },
} as const satisfies FakeCommits;

/**
 * PRのbaseが`vulnerableBase`の時に`reviewedCommit`を承認した後で、
 * PRが`revision`の状態になった時のレビュー情報を取得します。
 */
function collectReviewInfo(
  revision: PrRevision,
): Effect.Effect<ReviewInfo, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    mockedGetPrRevision.mockReturnValue(Effect.succeed(revision));
    const approvalBody = yield* renderApprovalBody("LGTM", reviewedCommit, vulnerableBase);
    const { octokit } = buildOctokit(commits, [
      ownReview({
        id: "own",
        state: "APPROVED",
        body: approvalBody,
        submittedAt: "2026-04-01T00:00:00Z",
      }),
    ]);
    return yield* getReviewInfo(octokit, context);
  });
}

describe("baseブランチの修正の取り消し", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetPrDiff.mockReturnValue(Effect.succeed({ text: "diff" } as const));
    mockedGetPrCommitLog.mockReturnValue(Effect.succeed({ log: "log" } as const));
    stubReviewMetadataEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.layer(claudeFakeLayer)((it) => {
    it.effect(
      "親を修正後のbaseに変えたコミットは、ツリーがレビューしたコミットと同じでも判定を引き継がない",
      () =>
        Effect.gen(function* () {
          const reviewInfo = yield* collectReviewInfo({
            baseSha: fixedBase,
            headSha: revertingHead,
          } as const);

          // 承認した前回のレビューは読めていて、取得に失敗して通常のレビューに倒れたわけではありません。
          expect(reviewInfo.failures).toEqual([] as const);
          expect(reviewInfo.previousReview?.event).toBe("APPROVED");
          expect(reviewInfo.previousReview?.metadata.commit).toBe(reviewedCommit);
          // headのツリーは前回と同じですが、差分の起点が修正後のbaseに変わっているので、
          // 差分には修正の取り消しが加わっています。スキルは通常のレビューを行います。
          expect(reviewInfo.incrementalChangeset).toEqual({
            baseSha: reviewedCommit,
            headSha: revertingHead,
            baseTreeSha: reviewedTree,
            headTreeSha: reviewedTree,
            baseMergeBaseTreeSha: vulnerableTree,
            headMergeBaseTreeSha: fixedTree,
            status: "diff-present",
          } as const);
        }),
    );

    it.effect("baseブランチが進んでも、親を変えずにコミットし直しただけなら判定を引き継げる", () =>
      Effect.gen(function* () {
        // 攻撃のテストと違うのはheadの親だけです。判定を引き継がない理由が差分の起点にあることを確かめます。
        const reviewInfo = yield* collectReviewInfo({
          baseSha: fixedBase,
          headSha: amendedHead,
        } as const);

        expect(reviewInfo.failures).toEqual([] as const);
        expect(reviewInfo.previousReview?.event).toBe("APPROVED");
        expect(reviewInfo.incrementalChangeset).toEqual({
          baseSha: reviewedCommit,
          headSha: amendedHead,
          baseTreeSha: reviewedTree,
          headTreeSha: reviewedTree,
          baseMergeBaseTreeSha: vulnerableTree,
          headMergeBaseTreeSha: vulnerableTree,
          status: "tree-identical",
        } as const);
      }),
    );
  });
});
