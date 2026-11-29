/**
 * プラグインが一時ファイルを置く作業ディレクトリを、
 * 他のユーザに読まれたり差し替えられたりしないように用意するモジュール。
 */

import process from "node:process";
import { Data, Effect, FileSystem, Option, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";

/** 作業ディレクトリが他者から読み書きできる状態にある場合の失敗。 */
export class UnsafeWorkDirectory extends Data.TaggedError("UnsafeWorkDirectory")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message(): string {
    return (
      `work directory is not private: ${this.path} (${this.reason}). ` +
      "TMPDIR等をユーザ専有のディレクトリに設定して再実行してください。"
    );
  }
}

/** 複数のプラグインやツールが共有する中間のディレクトリの名前。 */
const sharedDirectoryName = "coding-agent-work" as const;

/** group/otherの書き込み権限。 */
const writableByOthers = 0o022 as const;

/** group/otherの全ての権限。 */
const accessibleByOthers = 0o077 as const;

/**
 * ディレクトリを作成し、他者に差し替えられない状態であることを検証します。
 *
 * `makeDirectory`の`mode: 0o700`は既存ディレクトリには適用されないため、
 * 共有tmp配下で第三者が同名ディレクトリやシンボリックリンクを先回りで作成していると、
 * そのまま書き込んで内容を読まれたり別の場所へ誘導されたりする恐れがあります(CWE-377/CWE-59)。
 * 作成後にシンボリックリンクではない実ディレクトリであること・所有者が自プロセスであること・
 * `forbiddenMode`に含まれる権限がないことを検証し、満たさない場合は失敗します。
 */
function ensureOwnedDirectory(
  fs: FileSystem.FileSystem,
  path: string,
  forbiddenMode: number,
): Effect.Effect<void, PlatformError | UnsafeWorkDirectory> {
  return Effect.gen(function* () {
    yield* fs.makeDirectory(path, { recursive: true, mode: 0o700 });
    // `stat`はシンボリックリンクを辿るので、条件を満たすディレクトリを指すリンクを見逃します。
    // リンクを作った者は後からリンク先を変えられるので、リンクそのものを`lstat`で弾きます。
    const info = yield* fs.lstat(path);
    if (info.type !== "Directory") {
      return yield* new UnsafeWorkDirectory({ path, reason: `not a directory: ${info.type}` });
    }
    const processUid = process.getuid?.();
    const ownerUid = Option.getOrUndefined(info.uid);
    if (processUid != null && ownerUid != null && ownerUid !== processUid) {
      return yield* new UnsafeWorkDirectory({
        path,
        reason: `owned by another user: uid ${ownerUid}`,
      });
    }
    if ((info.mode & forbiddenMode) !== 0) {
      return yield* new UnsafeWorkDirectory({
        path,
        reason: `accessible by group/other: mode ${(info.mode & 0o777).toString(8)}`,
      });
    }
  });
}

/**
 * `personalWorkDir`の下にプラグインの作業用のベースディレクトリ`coding-agent-work/<pluginName>`を作成し、
 * そのパスを返します。
 *
 * ベースディレクトリだけを検証しても、
 * 中間の`coding-agent-work`を他者が所有していたり書き込めたりすると、
 * 検証した後でベースディレクトリを別のディレクトリに差し替えられます(CWE-367)。
 * そのため中間のディレクトリから順に検証します。
 * 中間のディレクトリは他のツールも使うので、他者からの書き込みだけを禁じます。
 * ベースディレクトリは他者からの読み取りも禁じます。
 */
export function ensurePluginWorkDirectory(
  personalWorkDir: string,
  pluginName: string,
): Effect.Effect<string, PlatformError | UnsafeWorkDirectory, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sharedDirectory = path.resolve(personalWorkDir, sharedDirectoryName);
    const baseDirectory = path.join(sharedDirectory, pluginName);
    yield* ensureOwnedDirectory(fs, sharedDirectory, writableByOthers);
    yield* ensureOwnedDirectory(fs, baseDirectory, accessibleByOthers);
    return baseDirectory;
  });
}
