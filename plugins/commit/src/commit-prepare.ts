import type { Path, FileSystem } from "effect";
import { Terminal, Effect } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process";
import { createWorkdirPath } from "./create-workdir";
import { getEditmsgPath } from "./get-editmsg-path";
import type { UnsafeWorkDirectory } from "./work-directory";
import { EmptyCommitError, writePatch } from "./write-patch";

/**
 * Gitリポジトリを整理して必要なパスと、
 * コミットの対象から外れて残る変更をJSON形式で標準出力に出力します。
 * 何もステージできるものが無い場合は失敗します。
 */
export const prepareCommit: Effect.Effect<
  void,
  PlatformError | EmptyCommitError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Terminal.Terminal
> = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal;
  const workdirPath = yield* createWorkdirPath;
  const [editmsgPath, { patchPath, unstagedChanges }] = yield* Effect.all(
    [getEditmsgPath(workdirPath), writePatch(workdirPath)],
    {
      concurrency: 2,
    },
  );
  const report = { editmsgPath, patchPath, unstagedChanges };
  yield* terminal.display(`${JSON.stringify(report)}\n`);
});
