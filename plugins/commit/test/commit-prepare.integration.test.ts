import { cwd, chdir } from "node:process";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Layer, Path, Terminal } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { afterEach, assert, describe, expect } from "vitest";
import { prepareCommit } from "../src/commit-prepare";

/**
 * `Terminal.display`に渡された文字列を`sink`に蓄積するテスト用のTerminal層です。
 * 標準出力へ実際に書き出す代わりに出力内容を検査できるようにします。
 */
function captureTerminal(sink: string[]): Layer.Layer<Terminal.Terminal> {
  return Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(80),
      rows: Effect.succeed(24),
      size: Effect.die(new Error("size is not used in this test")),
      readInput: Effect.die(new Error("readInput is not used in this test")),
      readLine: Effect.die(new Error("readLine is not used in this test")),
      display: (input) =>
        Effect.sync(() => {
          sink.push(input);
        }),
    }),
  );
}

describe("prepareCommit", () => {
  const originalCwd = cwd();
  afterEach(() => {
    // prepareCommitはcwdのGitリポジトリを操作するため、テストごとにcwdを戻します。
    chdir(originalCwd);
  });

  it.effect("editmsgPathとpatchPathのJSONを標準出力へ出力する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // 変更のあるGitリポジトリを用意します。
      const repo = yield* fs.makeTempDirectoryScoped();
      yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        spawner.exitCode(ChildProcess.make("git", ["init", "--quiet"], { cwd: repo })),
      );
      yield* fs.writeFileString(path.join(repo, "a.txt"), "hello\n");
      chdir(repo);

      // 作業ディレクトリの基点をスコープ付きの一時ディレクトリに差し替えます。
      // 差し替えないと実際の`XDG_RUNTIME_DIR`の下にパッチの入った作業ディレクトリが残ります。
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const output: string[] = [];
      yield* prepareCommit.pipe(
        Effect.provide(captureTerminal(output)),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );
      // displayが1回呼ばれ、末尾改行付きのJSONが出力されていることを確認します。
      expect(output).toHaveLength(1);
      assert(output[0] !== undefined);
      expect(output[0].endsWith("\n")).toBe(true);
      const report: unknown = JSON.parse(output[0]);
      assert(typeof report === "object" && report !== null);
      assert("editmsgPath" in report && "patchPath" in report);
      const { editmsgPath, patchPath } = report;
      assert(typeof editmsgPath === "string" && typeof patchPath === "string");
      expect(editmsgPath).toContain("COMMIT_EDITMSG");
      expect(patchPath).toContain("git-diff-for-commit.patch");
      // パッチが差し替えた基点の下の作業ディレクトリに作られていることを確認します。
      expect(path.dirname(path.dirname(patchPath))).toBe(
        path.join(runtimeDirectory, "coding-agent-work", "commit"),
      );
      // editmsgPathはパスを返すだけでファイルは生成しないことを確認します。
      // 空ファイルを作るとAIが`Write`ツールで書き込む前に読み込みを強いられて無駄になるためです。
      expect(yield* fs.exists(editmsgPath)).toBe(false);
      // patchPathのファイルは実際に生成されていることを確認します。
      expect(yield* fs.exists(patchPath)).toBe(true);
      // 全てをステージしたので、コミットから漏れて残る変更は空の配列です。
      assert("unstagedChanges" in report);
      expect(report.unstagedChanges).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ステージ済みの変更だけを対象にした時は残る変更の一覧もJSONに含める", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // 一部の変更だけをステージしたGitリポジトリを用意します。
      const repo = yield* fs.makeTempDirectoryScoped();
      yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        spawner.exitCode(ChildProcess.make("git", ["init", "--quiet"], { cwd: repo })),
      );
      yield* fs.writeFileString(path.join(repo, "staged.txt"), "staged\n");
      yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        spawner.exitCode(ChildProcess.make("git", ["add", "staged.txt"], { cwd: repo })),
      );
      yield* fs.writeFileString(path.join(repo, "left.txt"), "left\n");
      chdir(repo);

      // 作業ディレクトリの基点をスコープ付きの一時ディレクトリに差し替えます。
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const output: string[] = [];
      yield* prepareCommit.pipe(
        Effect.provide(captureTerminal(output)),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );
      expect(output).toHaveLength(1);
      assert(output[0] !== undefined);
      const report: unknown = JSON.parse(output[0]);
      assert(typeof report === "object" && report !== null);
      assert("unstagedChanges" in report);
      expect(report.unstagedChanges).toEqual(["?? left.txt"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
