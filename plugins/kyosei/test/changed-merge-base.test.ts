/**
 * headを変えないまま差分の起点だけを変えて、レビューしていない差分に判定を引き継がせる経路を再現するテスト。
 *
 * レビューするのは、PRのbaseとの共通の祖先からheadまでの差分です。
 * headのコミットが前回レビューした時と同じでも、共通の祖先が変われば差分は変わります。
 * 前回レビューしたコミットの共通の祖先を現在のPRのbaseから調べ直すと、
 * headが同じなら現在と同じ共通の祖先になるので、差分が変わったことに気付けません。
 * そのため、レビューした時の共通の祖先をレビューのフッターに記録して、それと照合します。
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

// 差分とコミットログの取得は経路に関わらないので、PRのコミットを確定させる所から差し替えます。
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

/** 全てのブランチの共通の祖先になるコミット。 */
const rootCommit = "0000000000000000000000000000000000000001";
const rootTree = "aaa0000000000000000000000000000000000000";
/** 前回レビューした時のPRのbaseだった、mainブランチのコミット。 */
const mainBase = "ba5e000000000000000000000000000000000001";
const mainTree = "bbb0000000000000000000000000000000000000";
/** mainブランチより前に分岐した、releaseブランチのコミット。mainブランチの変更を含みません。 */
const releaseBase = "ba5e000000000000000000000000000000000002";
const releaseTree = "ccc0000000000000000000000000000000000000";
/** PRの履歴の途中にある、脆弱性を修正したコミット。 */
const fixCommit = "f1f1000000000000000000000000000000000001";
const fixedTree = "ddd0000000000000000000000000000000000000";
/**
 * kyoseiがレビューして承認したコミット。現在のheadでもあります。
 * 履歴の途中の修正を取り消しているので、mainブランチとの差分には修正も取り消しも現れません。
 */
const reviewedCommit = "1111111111111111111111111111111111111111";
const reviewedTree = "eee0000000000000000000000000000000000000";

const commits = {
  [rootCommit]: { tree: rootTree, parents: [] },
  [mainBase]: { tree: mainTree, parents: [rootCommit] },
  [releaseBase]: { tree: releaseTree, parents: [rootCommit] },
  [fixCommit]: { tree: fixedTree, parents: [mainBase] },
  [reviewedCommit]: { tree: reviewedTree, parents: [fixCommit] },
} as const satisfies FakeCommits;

/**
 * PRのbaseが`mainBase`の時に`reviewedCommit`を承認した後で、
 * PRが`revision`の状態になった時のレビュー情報を取得します。
 * `recorded.mergeBase`は承認したレビューのフッターに記録されている共通の祖先です。
 * 空のオブジェクトを渡すと、記録するようになる前に投稿されたレビューと同じく、記録の無いフッターになります。
 */
function collectReviewInfo(
  revision: PrRevision,
  recorded: { readonly mergeBase?: string } = { mergeBase: mainBase },
): Effect.Effect<ReviewInfo, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    mockedGetPrRevision.mockReturnValue(Effect.succeed(revision));
    const approvalBody = yield* renderApprovalBody("LGTM", reviewedCommit, recorded.mergeBase);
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

describe("headを変えない差分の起点の変更", () => {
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
    it.effect("PRのbaseを別のブランチに付け替えたら、headが同じでも判定を引き継がない", () =>
      Effect.gen(function* () {
        // 差分の起点がmainブランチから全ての共通の祖先に変わるので、
        // 差分にはレビューしていないmainブランチの変更が丸ごと加わります。
        const reviewInfo = yield* collectReviewInfo({
          baseSha: releaseBase,
          headSha: reviewedCommit,
        } as const);

        // 承認した前回のレビューは読めていて、取得に失敗して通常のレビューに倒れたわけではありません。
        expect(reviewInfo.failures).toEqual([] as const);
        expect(reviewInfo.previousReview?.event).toBe("APPROVED");
        expect(reviewInfo.previousReview?.metadata.commit).toBe(reviewedCommit);
        // 判定できずに通常のレビューに倒れたのではなく、差分の起点のツリーが変わったことを根拠にしています。
        expect(reviewInfo.incrementalChangeset).toEqual({
          baseSha: reviewedCommit,
          headSha: reviewedCommit,
          baseTreeSha: reviewedTree,
          headTreeSha: reviewedTree,
          baseMergeBaseTreeSha: mainTree,
          headMergeBaseTreeSha: rootTree,
          status: "diff-present",
        } as const);
      }),
    );

    it.effect(
      "PRの履歴の一部がbaseブランチに取り込まれたら、headが同じでも判定を引き継がない",
      () =>
        Effect.gen(function* () {
          // baseブランチが履歴の途中の修正まで進むと、差分の起点が修正の後に変わるので、
          // 差分にはレビューした時には現れていなかった修正の取り消しが加わります。
          const reviewInfo = yield* collectReviewInfo({
            baseSha: fixCommit,
            headSha: reviewedCommit,
          } as const);

          expect(reviewInfo.failures).toEqual([] as const);
          expect(reviewInfo.previousReview?.event).toBe("APPROVED");
          expect(reviewInfo.previousReview?.metadata.commit).toBe(reviewedCommit);
          expect(reviewInfo.incrementalChangeset).toEqual({
            baseSha: reviewedCommit,
            headSha: reviewedCommit,
            baseTreeSha: reviewedTree,
            headTreeSha: reviewedTree,
            baseMergeBaseTreeSha: mainTree,
            headMergeBaseTreeSha: fixedTree,
            status: "diff-present",
          } as const);
        }),
    );

    it.effect("PRのbaseもheadも前回レビューした時のままなら判定を引き継げる", () =>
      Effect.gen(function* () {
        // 上の2件と違うのは現在のPRのbaseだけです。判定を引き継がない理由が差分の起点にあることを確かめます。
        const reviewInfo = yield* collectReviewInfo({
          baseSha: mainBase,
          headSha: reviewedCommit,
        } as const);

        expect(reviewInfo.failures).toEqual([] as const);
        expect(reviewInfo.previousReview?.event).toBe("APPROVED");
        expect(reviewInfo.incrementalChangeset).toEqual({
          baseSha: reviewedCommit,
          headSha: reviewedCommit,
          baseTreeSha: reviewedTree,
          headTreeSha: reviewedTree,
          baseMergeBaseTreeSha: mainTree,
          headMergeBaseTreeSha: mainTree,
          status: "tree-identical",
        } as const);
      }),
    );

    it.effect(
      "共通の祖先を記録していないレビューからは、何も変わっていなくても判定を引き継がない",
      () =>
        Effect.gen(function* () {
          // 記録が無いと、差分の起点が変わっていないことを確かめられません。
          const reviewInfo = yield* collectReviewInfo(
            { baseSha: mainBase, headSha: reviewedCommit } as const,
            {} as const,
          );

          expect(reviewInfo.failures).toEqual([] as const);
          expect(reviewInfo.previousReview?.event).toBe("APPROVED");
          expect(reviewInfo.previousReview?.metadata.mergeBase).toBe("unknown");
          expect(reviewInfo.incrementalChangeset).toEqual({
            baseSha: reviewedCommit,
            headSha: reviewedCommit,
            status: "lookup-failed",
          } as const);
        }),
    );
  });
});
