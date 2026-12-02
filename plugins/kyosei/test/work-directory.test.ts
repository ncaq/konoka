import process from "node:process";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { assert, describe, expect } from "vitest";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "../src/work-directory";

const pluginName = "example" as const;

const claudeCodeSessionId = "01234567-89ab-cdef-0123-456789abcdef" as const;

const openCodeSessionId = "ses_0123456789abcdefghijklmnop" as const;

/** 環境変数を`environment`だけにして`ensurePluginWorkDirectory`を呼び出します。 */
function ensureWithEnvironment(
  environment: Readonly<Record<string, string>>,
): Effect.Effect<string, PlatformError | UnsafeWorkDirectory, FileSystem.FileSystem | Path.Path> {
  return ensurePluginWorkDirectory(pluginName).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(environment)),
  );
}

/** Claude Codeが`<temporaryDirectory>/claude-<uid>`の下にセッションごとに作るディレクトリのパスです。 */
function claudeCodeDirectory(temporaryDirectory: string): Effect.Effect<string, never, Path.Path> {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    const uid = process.getuid?.();
    assert(uid != null, "このテストはuidのあるPOSIXの環境を前提とします");
    return path.join(temporaryDirectory, `claude-${uid}`);
  });
}

/** Claude Codeが作るのと同じ形と権限で、セッションのスクラッチパッドを作ります。 */
function makeScratchpad(
  temporaryDirectory: string,
  sessionId: string,
): Effect.Effect<string, PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scratchpad = path.join(
      yield* claudeCodeDirectory(temporaryDirectory),
      "-home-user-project",
      sessionId,
      "scratchpad",
    );
    yield* fs.makeDirectory(scratchpad, { recursive: true, mode: 0o700 });
    return scratchpad;
  });
}

describe("ensurePluginWorkDirectory", () => {
  describe("セッションの作業ディレクトリを使えない場合", () => {
    it.effect("中間のディレクトリとベースディレクトリを自ユーザ専有で作成する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root });

        const sharedDirectory = path.join(root, "coding-agent-work");
        expect(baseDirectory).toBe(path.join(sharedDirectory, pluginName));
        expect((yield* fs.lstat(sharedDirectory)).mode & 0o777).toBe(0o700);
        expect((yield* fs.lstat(baseDirectory)).mode & 0o777).toBe(0o700);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("既に正しく作成されていれば繰り返し呼び出せる", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();

        const first = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root });
        const second = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root });

        expect(second).toBe(first);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("`RUNNER_TEMP`を`XDG_RUNTIME_DIR`より優先する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const runnerTemp = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({
          RUNNER_TEMP: runnerTemp,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(runnerTemp, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("`RUNNER_TEMP`も`XDG_RUNTIME_DIR`も無ければOSの一時ディレクトリに作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({ TMPDIR: temporaryDirectory });

        expect(baseDirectory).toBe(path.join(temporaryDirectory, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("中間のディレクトリが他者から読めるだけなら許す", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        // 他のツールが既定の権限で先に作成した中間のディレクトリを模倣します。
        const sharedDirectory = path.join(root, "coding-agent-work");
        yield* fs.makeDirectory(sharedDirectory);
        yield* fs.chmod(sharedDirectory, 0o755);

        const baseDirectory = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root });

        expect(baseDirectory).toBe(path.join(sharedDirectory, pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("中間のディレクトリにgroup/otherが書き込める場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        // 第三者が中身を差し替えられる中間のディレクトリを模倣します。
        const sharedDirectory = path.join(root, "coding-agent-work");
        yield* fs.makeDirectory(sharedDirectory);
        yield* fs.chmod(sharedDirectory, 0o777);

        const error = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: sharedDirectory });
        // 検証に失敗した中間のディレクトリの下には何も作りません。
        expect(yield* fs.exists(path.join(sharedDirectory, pluginName))).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("中間のディレクトリがシンボリックリンクの場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        // リンク先が自ユーザ専有のディレクトリでも、リンクを作った者が後から向き先を変えられます。
        const target = yield* fs.makeTempDirectoryScoped();
        const sharedDirectory = path.join(root, "coding-agent-work");
        yield* fs.symlink(target, sharedDirectory);

        const error = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: sharedDirectory });
        expect(yield* fs.exists(path.join(target, pluginName))).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("ベースディレクトリがシンボリックリンクの場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const target = yield* fs.makeTempDirectoryScoped();
        const sharedDirectory = path.join(root, "coding-agent-work");
        yield* fs.makeDirectory(sharedDirectory, { mode: 0o700 });
        const baseDirectory = path.join(sharedDirectory, pluginName);
        yield* fs.symlink(target, baseDirectory);

        const error = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: baseDirectory });
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("ベースディレクトリがgroup/otherから読める場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const baseDirectory = path.join(root, "coding-agent-work", pluginName);
        yield* fs.makeDirectory(baseDirectory, { recursive: true, mode: 0o700 });
        yield* fs.chmod(baseDirectory, 0o755);

        const error = yield* ensureWithEnvironment({ XDG_RUNTIME_DIR: root }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: baseDirectory });
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });

  describe("Claude Codeのセッション", () => {
    it.effect("セッションIDで見つけたスクラッチパッドの中に作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
        const scratchpad = yield* makeScratchpad(claudeCodeTemporaryDirectory, claudeCodeSessionId);

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(scratchpad, "coding-agent-work", pluginName));
        expect((yield* fs.lstat(baseDirectory)).mode & 0o777).toBe(0o700);
        expect(yield* fs.readDirectory(xdgRuntimeDirectory)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("`CLAUDE_CODE_TMPDIR`が無ければOSの一時ディレクトリの下を探す", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const scratchpad = yield* makeScratchpad(temporaryDirectory, claudeCodeSessionId);

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          TMPDIR: temporaryDirectory,
        });

        expect(baseDirectory).toBe(path.join(scratchpad, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("OpenCodeのセッションIDもある場合はスクラッチパッドを優先する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const scratchpad = yield* makeScratchpad(temporaryDirectory, claudeCodeSessionId);

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          OPENCODE_SESSION_ID: openCodeSessionId,
          TMPDIR: temporaryDirectory,
        });

        expect(baseDirectory).toBe(path.join(scratchpad, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("スクラッチパッドが無いセッションでは`XDG_RUNTIME_DIR`に作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
        // `claude -p`のように、他のセッションのスクラッチパッドだけがある状態を模倣します。
        yield* makeScratchpad(claudeCodeTemporaryDirectory, "other-session");

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(xdgRuntimeDirectory, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("Claude Codeの一時ディレクトリが無ければ`XDG_RUNTIME_DIR`に作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(xdgRuntimeDirectory, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("パスの要素にならないセッションIDではスクラッチパッドを探さない", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
        // `<project>/../scratchpad`として解決されてしまうディレクトリを用意します。
        const claudeCode = yield* claudeCodeDirectory(claudeCodeTemporaryDirectory);
        yield* fs.makeDirectory(path.join(claudeCode, "-home-user-project"), {
          recursive: true,
          mode: 0o700,
        });
        yield* fs.makeDirectory(path.join(claudeCode, "scratchpad"), { mode: 0o700 });

        const baseDirectory = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: "..",
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(xdgRuntimeDirectory, "coding-agent-work", pluginName));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("スクラッチパッドまでのディレクトリにgroup/otherが書き込める場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
        const scratchpad = yield* makeScratchpad(claudeCodeTemporaryDirectory, claudeCodeSessionId);
        // 第三者がスクラッチパッドを差し替えられる状態を模倣します。
        const claudeCode = yield* claudeCodeDirectory(claudeCodeTemporaryDirectory);
        yield* fs.chmod(claudeCode, 0o777);

        const error = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: claudeCode });
        // 検証に失敗した場合は、他の場所に黙って戻らずに何も作りません。
        expect(yield* fs.exists(path.join(scratchpad, "coding-agent-work"))).toBe(false);
        expect(yield* fs.readDirectory(xdgRuntimeDirectory)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("スクラッチパッドがシンボリックリンクの場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeCodeTemporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const target = yield* fs.makeTempDirectoryScoped();
        const sessionDirectory = path.join(
          yield* claudeCodeDirectory(claudeCodeTemporaryDirectory),
          "-home-user-project",
          claudeCodeSessionId,
        );
        yield* fs.makeDirectory(sessionDirectory, { recursive: true, mode: 0o700 });
        const scratchpad = path.join(sessionDirectory, "scratchpad");
        yield* fs.symlink(target, scratchpad);

        const error = yield* ensureWithEnvironment({
          CLAUDE_CODE_SESSION_ID: claudeCodeSessionId,
          CLAUDE_CODE_TMPDIR: claudeCodeTemporaryDirectory,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: scratchpad });
        expect(yield* fs.readDirectory(target)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });

  describe("OpenCodeのセッション", () => {
    it.effect("OpenCodeの一時ディレクトリの下にセッションごとに作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
        // OpenCodeは他のユーザから読める権限で一時ディレクトリを作ります。
        const openCodeDirectory = path.join(temporaryDirectory, "opencode");
        yield* fs.makeDirectory(openCodeDirectory);
        yield* fs.chmod(openCodeDirectory, 0o755);

        const baseDirectory = yield* ensureWithEnvironment({
          OPENCODE_SESSION_ID: openCodeSessionId,
          TMPDIR: temporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        const pluginDirectory = path.join(openCodeDirectory, "coding-agent-work", pluginName);
        expect(baseDirectory).toBe(path.join(pluginDirectory, openCodeSessionId));
        expect((yield* fs.lstat(pluginDirectory)).mode & 0o777).toBe(0o700);
        expect((yield* fs.lstat(baseDirectory)).mode & 0o777).toBe(0o700);
        expect(yield* fs.readDirectory(xdgRuntimeDirectory)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("OpenCodeの一時ディレクトリが無ければ作る", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({
          OPENCODE_SESSION_ID: openCodeSessionId,
          TMPDIR: temporaryDirectory,
        });

        expect(baseDirectory).toBe(
          path.join(
            temporaryDirectory,
            "opencode",
            "coding-agent-work",
            pluginName,
            openCodeSessionId,
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("OpenCodeの一時ディレクトリにgroup/otherが書き込める場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const openCodeDirectory = path.join(temporaryDirectory, "opencode");
        yield* fs.makeDirectory(openCodeDirectory);
        yield* fs.chmod(openCodeDirectory, 0o777);

        const error = yield* ensureWithEnvironment({
          OPENCODE_SESSION_ID: openCodeSessionId,
          TMPDIR: temporaryDirectory,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: openCodeDirectory });
        expect(yield* fs.readDirectory(openCodeDirectory)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("セッションのディレクトリがgroup/otherから読める場合は失敗する", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const sessionDirectory = path.join(
          temporaryDirectory,
          "opencode",
          "coding-agent-work",
          pluginName,
          openCodeSessionId,
        );
        yield* fs.makeDirectory(sessionDirectory, { recursive: true, mode: 0o700 });
        yield* fs.chmod(sessionDirectory, 0o755);

        const error = yield* ensureWithEnvironment({
          OPENCODE_SESSION_ID: openCodeSessionId,
          TMPDIR: temporaryDirectory,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: sessionDirectory });
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("パスの要素にならないセッションIDは無いものとして扱う", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();

        const baseDirectory = yield* ensureWithEnvironment({
          OPENCODE_SESSION_ID: "../escape",
          TMPDIR: temporaryDirectory,
          XDG_RUNTIME_DIR: xdgRuntimeDirectory,
        });

        expect(baseDirectory).toBe(path.join(xdgRuntimeDirectory, "coding-agent-work", pluginName));
        expect(yield* fs.readDirectory(temporaryDirectory)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });
});
