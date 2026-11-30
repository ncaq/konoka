/**
 * 前回レビュー対象コミットから現headまでの「増分changeset」を判定するモジュール。
 *
 * レビューを省略してよいのは、レビューする差分が前回レビューした時と同一の場合だけです。
 * レビューする差分は、PRのbaseとの共通の祖先(マージベース)からheadまでの差分です。
 * そのためheadのツリーとマージベースのツリーの両方が、前回レビューしたコミットと同一であることを確かめます。
 * headのツリーだけを比べると、baseブランチに入った変更の取り消しを見落とします。
 * 親を新しいbaseにして、ツリーを前回レビューしたコミットと同じにしたコミットをforce pushすると、
 * headのツリーは同一のまま、差分にbaseブランチの変更の取り消しが加わるためです。
 *
 * GitHubの比較APIが返す差分からは判定しません。
 * 比較APIが返すのは共通の祖先からの差分なので、前回のコミットより前の状態に戻すと差分が空になり、
 * 返すファイルの件数にも上限があるので、変更されたファイルが全て載るとは限らないためです。
 * 変更行数が0でも、名前の変更や実行権限の変更やバイナリの差し替えは挙動を変えます。
 * ツリーのSHAはディレクトリの内容全体から決まるので、同一なら内容に違いが無いことを確かめられます。
 * 比較APIは、マージベースのコミットを調べるためだけに使います。
 */

import { Data, Effect, Result, Schema } from "effect";
import type { Octokit } from "octokit";
import type { PrRevision } from "./changeset";
import type { PrIdentifier } from "./context-type";
import { ShaSchema } from "./review-schema";

/** GitHub APIからの増分changeset情報の取得に失敗した場合の失敗。 */
class IncrementalChangesetLookupError extends Data.TaggedError("IncrementalChangesetLookupError")<{
  readonly cause: unknown;
}> {
  override get message(): string {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

export const IncrementalChangesetStatusSchema = Schema.Literals([
  // headのtree SHAもマージベースのtree SHAも同一。
  // コミットメッセージだけの修正 / 署名し直し / baseが進んでいない状態でのforce pushして同一など。
  "tree-identical",
  // headのtree SHAかマージベースのtree SHAが異なる。レビューする差分が変わっているので通常レビューに倒します。
  "diff-present",
  // API取得に失敗。SHAがGCで消えた等。フェイルセーフで通常レビューに倒します。
  "lookup-failed",
]);

/**
 * 増分changesetの出力スキーマ。
 * `status`単一フィールドでスキップ可否と理由を表します。
 * `baseSha`は前回レビューしたコミットで、PRのbaseではありません。
 * `baseMergeBaseTreeSha`と`headMergeBaseTreeSha`は、
 * それぞれ前回レビューしたコミットとheadについての、PRのbaseとのマージベースのツリーです。
 * headのツリーが異なる時はマージベースを調べないので、マージベースのフィールドを省いて返します。
 * `lookup-failed`時はbaseSha/headSha/status以外のフィールドを省いて返します。
 */
export const IncrementalChangesetSchema = Schema.Struct({
  baseSha: ShaSchema,
  headSha: ShaSchema,
  baseTreeSha: Schema.optionalKey(ShaSchema),
  headTreeSha: Schema.optionalKey(ShaSchema),
  baseMergeBaseTreeSha: Schema.optionalKey(ShaSchema),
  headMergeBaseTreeSha: Schema.optionalKey(ShaSchema),
  status: IncrementalChangesetStatusSchema,
});

/** コミットのツリーのSHAを取得します。 */
function getCommitTreeSha(
  octokit: Octokit,
  target: PrIdentifier,
  sha: string,
): Effect.Effect<string, IncrementalChangesetLookupError> {
  return Effect.tryPromise({
    try: async () => {
      const response = await octokit.rest.git.getCommit({
        owner: target.owner,
        repo: target.repo,
        commit_sha: sha,
      });
      return response.data.tree.sha;
    },
    catch: (cause) => new IncrementalChangesetLookupError({ cause }),
  });
}

/**
 * PRのbase(`prBaseSha`)と`commitSha`のマージベースのツリーのSHAを取得します。
 * レビューする差分を取得する時と同じく、baseとコミットを`...`で繋いで比較した時の共通の祖先です。
 */
function getMergeBaseTreeSha(
  octokit: Octokit,
  target: PrIdentifier,
  prBaseSha: string,
  commitSha: string,
): Effect.Effect<string, IncrementalChangesetLookupError> {
  return Effect.tryPromise({
    try: async () => {
      const response = await octokit.rest.repos.compareCommitsWithBasehead({
        owner: target.owner,
        repo: target.repo,
        basehead: `${prBaseSha}...${commitSha}`,
        // 使うのはマージベースだけなので、コミットの一覧は最小限にします。
        per_page: 1,
      });
      return response.data.merge_base_commit.commit.tree.sha;
    },
    catch: (cause) => new IncrementalChangesetLookupError({ cause }),
  });
}

/** 判定に使ったツリーと、そこから決まる`status`。 */
type Judgement = Pick<
  typeof IncrementalChangesetSchema.Type,
  "baseTreeSha" | "headTreeSha" | "baseMergeBaseTreeSha" | "headMergeBaseTreeSha"
> & {
  readonly status: "tree-identical" | "diff-present";
};

/**
 * 前回レビューしたコミット(`reviewedSha`)とPRの現在のheadで、レビューする差分が同一かを判定します。
 * headのツリーが異なれば差分は変わっているので、マージベースは調べません。
 */
function judge(
  octokit: Octokit,
  target: PrIdentifier,
  reviewedSha: string,
  revision: PrRevision,
): Effect.Effect<Judgement, IncrementalChangesetLookupError> {
  return Effect.gen(function* () {
    const [baseTreeSha, headTreeSha] = yield* Effect.all(
      [
        getCommitTreeSha(octokit, target, reviewedSha),
        getCommitTreeSha(octokit, target, revision.headSha),
      ],
      { concurrency: "unbounded" },
    );
    if (baseTreeSha !== headTreeSha) {
      return { baseTreeSha, headTreeSha, status: "diff-present" } as const;
    }
    const [baseMergeBaseTreeSha, headMergeBaseTreeSha] = yield* Effect.all(
      [
        getMergeBaseTreeSha(octokit, target, revision.baseSha, reviewedSha),
        getMergeBaseTreeSha(octokit, target, revision.baseSha, revision.headSha),
      ],
      { concurrency: "unbounded" },
    );
    return {
      baseTreeSha,
      headTreeSha,
      baseMergeBaseTreeSha,
      headMergeBaseTreeSha,
      status: baseMergeBaseTreeSha === headMergeBaseTreeSha ? "tree-identical" : "diff-present",
    } as const;
  });
}

function buildLookupFailed(
  baseSha: string,
  headSha: string,
): typeof IncrementalChangesetSchema.Type {
  return Schema.decodeUnknownSync(IncrementalChangesetSchema)({
    baseSha,
    headSha,
    status: "lookup-failed",
  });
}

/**
 * 前回レビュー対象コミット(`reviewedSha`)からPRの現在のhead(`revision.headSha`)までの増分を判定します。
 * `revision`には、レビューする差分を取得したのと同じPRのbaseとheadを渡します。
 * APIエラーは`Effect.fail`にせず`status: "lookup-failed"`にフォールバックさせます。
 */
export function getIncrementalChangeset(
  octokit: Octokit,
  target: PrIdentifier,
  reviewedSha: string,
  revision: PrRevision,
): Effect.Effect<typeof IncrementalChangesetSchema.Type, never> {
  return Effect.gen(function* () {
    const judged = yield* judge(octokit, target, reviewedSha, revision).pipe(Effect.result);

    if (Result.isFailure(judged)) {
      yield* Effect.logWarning(
        `failed to compute incremental changeset: ${judged.failure.message}`,
      );
      return buildLookupFailed(reviewedSha, revision.headSha);
    }

    // 内部で組み立てた値なのでデコード失敗はプログラムの欠陥として扱い、`orDie`で欠陥に変換します。
    return yield* Effect.orDie(
      Schema.decodeUnknownEffect(IncrementalChangesetSchema)({
        baseSha: reviewedSha,
        headSha: revision.headSha,
        ...judged.success,
      }),
    );
  });
}
