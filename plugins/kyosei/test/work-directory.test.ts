import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { describe, expect } from "vitest";
import { ensurePluginWorkDirectory } from "../src/work-directory";

const pluginName = "example" as const;

describe("ensurePluginWorkDirectory", () => {
  it.effect("中間のディレクトリとベースディレクトリを自ユーザ専有で作成する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();

      const baseDirectory = yield* ensurePluginWorkDirectory(root, pluginName);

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

      const first = yield* ensurePluginWorkDirectory(root, pluginName);
      const second = yield* ensurePluginWorkDirectory(root, pluginName);

      expect(second).toBe(first);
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

      const baseDirectory = yield* ensurePluginWorkDirectory(root, pluginName);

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

      const error = yield* ensurePluginWorkDirectory(root, pluginName).pipe(Effect.flip);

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

      const error = yield* ensurePluginWorkDirectory(root, pluginName).pipe(Effect.flip);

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

      const error = yield* ensurePluginWorkDirectory(root, pluginName).pipe(Effect.flip);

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

      const error = yield* ensurePluginWorkDirectory(root, pluginName).pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory", path: baseDirectory });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
