import { Data, Effect, FileSystem, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** Raised when there is nothing to commit. */
export class EmptyCommitError extends Data.TaggedError("EmptyCommitError")<{
  readonly message: string;
}> {}

/**
 * gitコマンドを指定された引数で実行し、
 * 標準出力をトリムして返します。
 */
function git(
  ...args: readonly string[]
): Effect.Effect<string, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.string(ChildProcess.make("git", args)),
  ).pipe(Effect.map((s) => s.trimEnd()));
}

/**
 * 機械に優しい方法で`git status`を出力します。
 */
function gitStatusPorcelain(): Effect.Effect<
  string,
  PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return git("status", "--porcelain");
}

/**
 * 現在の状態を全てステージします。
 */
function gitAddAll(): Effect.Effect<void, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return git("add", "--all");
}

/**
 * コミット前に相応しいgitのdiffを生成します。
 */
function gitDiffForCommit(): Effect.Effect<
  string,
  PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return git("diff", "--cached", "--no-color", "--no-ext-diff");
}

/**
 * `git status --porcelain`の出力から、
 * ステージされている変更があるかを判定します。
 */
export function hasStagedChanges(status: string): boolean {
  return status.split("\n").some((line) => {
    const index = line[0];
    return index != null && index !== " " && index !== "?";
  });
}

/**
 * `git status --porcelain`の出力から、
 * ワークツリーに未ステージの変更がある行を抜き出します。
 * 未追跡のファイルの行も含みます。
 */
export function listUnstagedChanges(status: string): readonly string[] {
  return status.split("\n").filter((line) => {
    const worktree = line[1];
    return worktree != null && worktree !== " ";
  });
}

/**
 * 現在の状態をチェックして、
 * 変更があるのにステージされたファイルが存在しない場合は全てステージします。
 * ステージ済みの変更だけを対象にした場合は、
 * 対象から外れて残る変更を`git status --porcelain`の形式の行で返します。
 * 全てをステージした場合は何も残らないので空の配列を返します。
 */
const ensureStaged: Effect.Effect<
  readonly string[],
  PlatformError | EmptyCommitError,
  ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  const status = yield* gitStatusPorcelain();
  if (status === "") {
    // 差分がまったくない場合はエラー。
    return yield* new EmptyCommitError({ message: "No changes to commit." });
  }
  if (!hasStagedChanges(status)) {
    // 変更があるのにステージされていない場合は全てステージする。
    yield* gitAddAll();
    return [];
  }
  // ステージ済みの変更だけを対象にするので、それ以外の変更はコミットから漏れる。
  return listUnstagedChanges(status);
});

/** `writePatch`の結果です。 */
export interface WrittenPatch {
  /** ステージされた差分を書き出したpatchファイルのパスです。 */
  readonly patchPath: string;
  /**
   * コミットの対象から外れて残る変更の、
   * `git status --porcelain`の形式の行です。
   * 未ステージの変更と未追跡のファイルが入ります。
   */
  readonly unstagedChanges: readonly string[];
}

/**
 * Gitの前処理を行って、
 * 差分内容をpatchファイルとして書き込み、
 * そのファイルパスとコミットの対象から外れて残る変更を返します。
 */
export function writePatch(
  workdirPath: string,
): Effect.Effect<
  WrittenPatch,
  EmptyCommitError | PlatformError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const unstagedChanges = yield* ensureStaged;
    const diff = yield* gitDiffForCommit();
    if (diff === "") {
      return yield* new EmptyCommitError({ message: "No staged changes to commit." });
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const patchPath = path.join(workdirPath, "git-diff-for-commit.patch");
    yield* fs.writeFileString(patchPath, diff);
    return { patchPath, unstagedChanges };
  });
}
