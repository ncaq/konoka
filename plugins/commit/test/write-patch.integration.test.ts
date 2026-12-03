import { chdir, cwd } from "node:process";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Cause, Effect, Exit, FileSystem, Option, Path, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { afterEach, assert, describe, expect } from "vitest";
import { EmptyCommitError, writePatch } from "../src/write-patch";

/** 指定ディレクトリでgitコマンドを実行し、標準出力を返します。 */
function gitIn(
  cwd: string,
  ...args: readonly string[]
): Effect.Effect<string, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.string(ChildProcess.make("git", args, { cwd })),
  );
}

/**
 * 指定ディレクトリで全ての変更をコミットします。
 * 利用者のgit設定(コミット署名やフックなど)に左右されないように、
 * グローバル設定とシステム設定を読まずにコミットします。
 */
function commitAllIn(
  cwd: string,
): Effect.Effect<void, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    yield* gitIn(cwd, "add", "--all");
    yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
      spawner.string(
        ChildProcess.make("git", ["commit", "--quiet", "--message", "initial"], {
          cwd,
          extendEnv: true,
          env: {
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_AUTHOR_NAME: "konoka",
            GIT_AUTHOR_EMAIL: "konoka@example.com",
            GIT_COMMITTER_NAME: "konoka",
            GIT_COMMITTER_EMAIL: "konoka@example.com",
          },
        }),
      ),
    );
  });
}

/** スコープに紐づく一時ディレクトリに空のGitリポジトリを初期化してそのパスを返します。 */
const initRepo: Effect.Effect<
  string,
  PlatformError,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* gitIn(dir, "init", "--quiet");
  return dir;
});

describe("writePatch", () => {
  const originalCwd = cwd();
  afterEach(() => {
    // writePatchはcwdのGitリポジトリを操作するため、テストごとにcwdを戻します。
    chdir(originalCwd);
  });

  it.effect("変更が何も無ければ`EmptyCommitError`で失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repo = yield* initRepo;
      const workdir = yield* fs.makeTempDirectoryScoped();
      chdir(repo);
      const exit = yield* Effect.exit(writePatch(workdir));
      assert(Exit.isFailure(exit));
      const failure = Cause.findErrorOption(exit.cause);
      assert(Option.isSome(failure));
      expect(failure.value).toBeInstanceOf(EmptyCommitError);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("未ステージの変更を自動でステージしてpatchファイルを書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* initRepo;
      yield* fs.writeFileString(path.join(repo, "a.txt"), "hello\n");
      const workdir = yield* fs.makeTempDirectoryScoped();
      chdir(repo);
      const { patchPath, unstagedChanges } = yield* writePatch(workdir);
      expect(patchPath).toBe(path.join(workdir, "git-diff-for-commit.patch"));
      // 全てをステージしたので、コミットから漏れて残る変更はありません。
      expect(unstagedChanges).toEqual([]);
      // 実際にファイルが書き出され、内容が`git diff --cached`と一致することを確認します。
      const expected = (yield* gitIn(
        repo,
        "diff",
        "--cached",
        "--no-color",
        "--no-ext-diff",
      )).trimEnd();
      const actual = yield* fs.readFileString(patchPath);
      expect(actual).toBe(expected);
      expect(actual).toContain("a.txt");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("既にステージ済みの変更からpatchファイルを書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* initRepo;
      yield* fs.writeFileString(path.join(repo, "b.txt"), "world\n");
      yield* gitIn(repo, "add", "b.txt");
      const workdir = yield* fs.makeTempDirectoryScoped();
      chdir(repo);
      const { patchPath, unstagedChanges } = yield* writePatch(workdir);
      expect(yield* fs.readFileString(patchPath)).toContain("b.txt");
      expect(unstagedChanges).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ステージ済みの変更だけを対象にした時はコミットから漏れて残る変更を返す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* initRepo;
      // 削除するファイルと、それを参照するファイルをコミットしておきます。
      yield* fs.writeFileString(path.join(repo, "removed.txt"), "removed\n");
      yield* fs.writeFileString(path.join(repo, "referrer.txt"), "see removed.txt\n");
      yield* commitAllIn(repo);
      // 削除だけをステージしてから、参照していた側を編集し、新しいファイルも作ります。
      yield* fs.remove(path.join(repo, "removed.txt"));
      yield* gitIn(repo, "add", "removed.txt");
      yield* fs.writeFileString(path.join(repo, "referrer.txt"), "no reference\n");
      yield* fs.writeFileString(path.join(repo, "untracked.txt"), "new\n");
      const workdir = yield* fs.makeTempDirectoryScoped();
      chdir(repo);
      const { patchPath, unstagedChanges } = yield* writePatch(workdir);
      // patchファイルにはステージ済みの削除だけが入ります。
      const patch = yield* fs.readFileString(patchPath);
      expect(patch).toContain("removed.txt");
      expect(patch).not.toContain("referrer.txt");
      // 未ステージの編集と未追跡のファイルが、漏れて残る変更として返ります。
      expect(unstagedChanges).toEqual([" M referrer.txt", "?? untracked.txt"]);
      // 残る変更は自動ではステージされません。
      const status = yield* gitIn(repo, "status", "--porcelain");
      expect(status).toContain(" M referrer.txt");
      expect(status).toContain("?? untracked.txt");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
