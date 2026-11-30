/**
 * 前回レビュー対象コミットから現headまでの「増分changeset」を判定するモジュール。
 *
 * レビューを省略してよいのは、レビューする差分が前回レビューした時と同一の場合だけです。
 * レビューする差分は、PRのbaseとの共通の祖先(マージベース)からheadまでの差分です。
 * そのためheadのツリーとマージベースのツリーの両方が、前回レビューした時と同一であることを確かめます。
 * headのツリーだけを比べると、差分の起点が変わったことを見落とします。
 * 以下のような場合に、headのツリーは同一のまま、レビューしていない差分になります。
 *
 * - 親を新しいbaseにして、ツリーを前回レビューしたコミットと同じにしたコミットをforce pushする
 * - headを変えずに、PRのbaseを別のブランチに付け替える
 * - headを変えないまま、PRの履歴の一部がbaseブランチに取り込まれる
 *
 * 前回レビューした時のマージベースは、後から調べ直さず、レビューした時に記録したものを使います。
 * 現在のPRのbaseから調べ直すと、headが同じなら現在と同じマージベースになり、
 * 差分の起点が変わったことに気付けないためです。
 *
 * GitHubの比較APIが返す差分からは判定しません。
 * 比較APIが返すのは共通の祖先からの差分なので、前回のコミットより前の状態に戻すと差分が空になり、
 * 返すファイルの件数にも上限があるので、変更されたファイルが全て載るとは限らないためです。
 * 変更行数が0でも、名前の変更や実行権限の変更やバイナリの差し替えは挙動を変えます。
 * ツリーのSHAはディレクトリの内容全体から決まるので、同一なら内容に違いが無いことを確かめられます。
 */

import { Data, Effect, Result, Schema } from "effect";
import type { Octokit } from "octokit";
import type { PrIdentifier } from "./context-type";
import { ShaSchema } from "./review-schema";

/** 増分changesetの判定に必要な情報を得られなかった場合の失敗。 */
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
  // 判定に必要な情報を得られなかった。API取得の失敗や、マージベースが分からない場合など。
  // フェイルセーフで通常レビューに倒します。
  "lookup-failed",
]);

/**
 * 増分changesetの出力スキーマ。
 * `status`単一フィールドでスキップ可否と理由を表します。
 * `baseSha`は前回レビューしたコミットで、PRのbaseではありません。
 * `baseMergeBaseTreeSha`と`headMergeBaseTreeSha`は、
 * それぞれ前回レビューした時と現在の、PRのbaseとのマージベースのツリーです。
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

/**
 * レビューする差分の両端のコミット。
 * 差分は`mergeBaseSha`から`headSha`までです。
 */
export interface DiffEndpoints {
  /**
   * PRのbaseとheadのマージベースのコミット。
   * 取得できなかった場合と、前回のレビューが記録していない場合は省きます。
   */
  readonly mergeBaseSha?: string;
  readonly headSha: string;
}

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

/** 判定に使ったツリーと、そこから決まる`status`。 */
type Judgement = Pick<
  typeof IncrementalChangesetSchema.Type,
  "baseTreeSha" | "headTreeSha" | "baseMergeBaseTreeSha" | "headMergeBaseTreeSha"
> & {
  readonly status: "tree-identical" | "diff-present";
};

/**
 * 前回レビューした差分(`reviewed`)と現在の差分(`current`)が同一かを判定します。
 * headのツリーが異なれば差分は変わっているので、マージベースは調べません。
 * headのツリーが同じでも、どちらかのマージベースが分からなければ、
 * 差分の起点が変わっていないことを確かめられないので失敗します。
 */
function judge(
  octokit: Octokit,
  target: PrIdentifier,
  reviewed: DiffEndpoints,
  current: DiffEndpoints,
): Effect.Effect<Judgement, IncrementalChangesetLookupError> {
  return Effect.gen(function* () {
    const [baseTreeSha, headTreeSha] = yield* Effect.all(
      [
        getCommitTreeSha(octokit, target, reviewed.headSha),
        getCommitTreeSha(octokit, target, current.headSha),
      ],
      { concurrency: "unbounded" },
    );
    if (baseTreeSha !== headTreeSha) {
      return { baseTreeSha, headTreeSha, status: "diff-present" } as const;
    }
    if (reviewed.mergeBaseSha == null) {
      return yield* new IncrementalChangesetLookupError({
        cause: "the previous review does not record its merge base",
      });
    }
    if (current.mergeBaseSha == null) {
      return yield* new IncrementalChangesetLookupError({
        cause: "the current merge base is unknown",
      });
    }
    const [baseMergeBaseTreeSha, headMergeBaseTreeSha] = yield* Effect.all(
      [
        getCommitTreeSha(octokit, target, reviewed.mergeBaseSha),
        getCommitTreeSha(octokit, target, current.mergeBaseSha),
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
 * 前回レビューした差分(`reviewed`)から現在の差分(`current`)までの増分を判定します。
 * `reviewed`には前回のレビューが記録したコミットを、
 * `current`には今回レビューする差分を取得したのと同じコミットを渡します。
 * 判定に必要な情報を得られなければ、`Effect.fail`にせず`status: "lookup-failed"`にフォールバックさせます。
 */
export function getIncrementalChangeset(
  octokit: Octokit,
  target: PrIdentifier,
  reviewed: DiffEndpoints,
  current: DiffEndpoints,
): Effect.Effect<typeof IncrementalChangesetSchema.Type, never> {
  return Effect.gen(function* () {
    const judged = yield* judge(octokit, target, reviewed, current).pipe(Effect.result);

    if (Result.isFailure(judged)) {
      yield* Effect.logWarning(
        `failed to compute incremental changeset: ${judged.failure.message}`,
      );
      return buildLookupFailed(reviewed.headSha, current.headSha);
    }

    // 内部で組み立てた値なのでデコード失敗はプログラムの欠陥として扱い、`orDie`で欠陥に変換します。
    return yield* Effect.orDie(
      Schema.decodeUnknownEffect(IncrementalChangesetSchema)({
        baseSha: reviewed.headSha,
        headSha: current.headSha,
        ...judged.success,
      }),
    );
  });
}
