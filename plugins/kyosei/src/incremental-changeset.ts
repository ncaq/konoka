/**
 * 前回レビュー対象コミットから現headまでの「増分changeset」を判定するモジュール。
 *
 * レビューを省略してよいのは、前回レビューしたコミットとツリーが同一の場合だけです。
 * GitHubの比較APIの結果からは判定しません。
 * 比較APIが返すのは共通の祖先からの差分なので、前回のコミットより前の状態に戻すと差分が空になり、
 * 返すファイルの件数にも上限があるので、変更されたファイルが全て載るとは限らないためです。
 * 変更行数が0でも、名前の変更や実行権限の変更やバイナリの差し替えは挙動を変えます。
 * ツリーのSHAはディレクトリの内容全体から決まるので、同一なら内容に違いが無いことを確かめられます。
 */

import { Data, Effect, Result, Schema } from "effect";
import type { Octokit } from "octokit";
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
  "tree-identical", // tree SHA同一。rebase no-edit / 署名し直し / force pushして同一など。
  "diff-present", // tree SHAが異なる。何らかの変更があるので通常レビューに倒します。
  "lookup-failed", // API取得に失敗。SHAがGCで消えた等。フェイルセーフで通常レビューに倒します。
]);

/**
 * 増分changesetの出力スキーマ。
 * `status`単一フィールドでスキップ可否と理由を表します。
 * `lookup-failed`時はbaseSha/headSha/status以外のフィールドを省いて返します。
 */
export const IncrementalChangesetSchema = Schema.Struct({
  baseSha: ShaSchema,
  headSha: ShaSchema,
  baseTreeSha: Schema.optionalKey(ShaSchema),
  headTreeSha: Schema.optionalKey(ShaSchema),
  status: IncrementalChangesetStatusSchema,
});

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
 * 前回レビュー対象コミット(`baseSha`)から現head(`headSha`)までの増分を判定します。
 * APIエラーは`Effect.fail`にせず`status: "lookup-failed"`にフォールバックさせます。
 */
export function getIncrementalChangeset(
  octokit: Octokit,
  target: PrIdentifier,
  baseSha: string,
  headSha: string,
): Effect.Effect<typeof IncrementalChangesetSchema.Type, never> {
  return Effect.gen(function* () {
    const fetched = yield* Effect.all(
      [getCommitTreeSha(octokit, target, baseSha), getCommitTreeSha(octokit, target, headSha)],
      { concurrency: "unbounded" },
    ).pipe(Effect.result);

    if (Result.isFailure(fetched)) {
      yield* Effect.logWarning(
        `failed to compute incremental changeset: ${fetched.failure.message}`,
      );
      return buildLookupFailed(baseSha, headSha);
    }

    const [baseTreeSha, headTreeSha] = fetched.success;
    const status: "tree-identical" | "diff-present" =
      baseTreeSha === headTreeSha ? "tree-identical" : "diff-present";
    // 内部で組み立てた値なのでデコード失敗はプログラムの欠陥として扱い、`orDie`で欠陥に変換します。
    return yield* Effect.orDie(
      Schema.decodeUnknownEffect(IncrementalChangesetSchema)({
        baseSha,
        headSha,
        baseTreeSha,
        headTreeSha,
        status,
      }),
    );
  });
}
