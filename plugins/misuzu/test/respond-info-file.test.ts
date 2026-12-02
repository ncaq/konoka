import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { FileSystem, Path, ConfigProvider, Effect, Schema, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { describe, expect } from "vitest";
import {
  readRespondInfoFile,
  writeRespondInfoFile,
  type RespondInfo,
} from "../src/respond-info-file";
import type { UnsafeWorkDirectory } from "../src/work-directory";

const githubRespondInfo = {
  context: {
    pr: { owner: "test", repo: "repo", prNumber: 1 },
    host: "github.com",
    focus: { kind: "review", databaseId: 123 },
  },
  conversation: {
    title: "Test PR",
    body: "Body",
    author: "test-user",
    url: "https://github.com/test/repo/pull/1",
    headRefName: "feature-branch",
    baseRefName: "master",
    comments: [],
    reviews: [],
    reviewThreads: [],
  },
} as const satisfies RespondInfo;

const localRespondInfo = {
  context: {},
} as const satisfies RespondInfo;

describe("writeRespondInfoFile", () => {
  it.effect("`RUNNER_TEMP`を`XDG_RUNTIME_DIR`より優先する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runnerTemp = yield* fs.makeTempDirectoryScoped();
      const xdgRuntimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePath = yield* writeRespondInfoFile(localRespondInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            RUNNER_TEMP: runnerTemp,
            XDG_RUNTIME_DIR: xdgRuntimeDirectory,
          }),
        ),
      );

      expect(filePath.startsWith(path.join(runnerTemp, "coding-agent-work"))).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("対応情報を1つのファイルへ書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePath = yield* writeRespondInfoFile(githubRespondInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );

      const expectedDirectory = path.join(runtimeDirectory, "coding-agent-work", "misuzu");
      const workDirectory = path.dirname(filePath);
      expect(path.dirname(workDirectory)).toBe(expectedDirectory);
      expect(path.basename(workDirectory)).toMatch(/^respond-info-/);
      expect(path.isAbsolute(filePath)).toBe(true);
      expect(path.basename(filePath)).toBe("respond-info.json");
      expect(yield* fs.readDirectory(workDirectory)).toEqual(["respond-info.json"]);

      expect(JSON.parse(yield* fs.readFileString(filePath))).toEqual(githubRespondInfo);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("conversationがない場合はキーを省略する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const filePath = yield* writeRespondInfoFile(localRespondInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
      );

      const written: unknown = JSON.parse(yield* fs.readFileString(filePath));
      expect(written).not.toHaveProperty("conversation");
      expect(written).toEqual(localRespondInfo);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ベースディレクトリがgroup/otherから読める場合は失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      // 第三者が緩い権限で先回り作成したベースディレクトリを模倣します。
      const baseDirectory = path.join(runtimeDirectory, "coding-agent-work", "misuzu");
      yield* fs.makeDirectory(baseDirectory, { recursive: true });
      yield* fs.chmod(baseDirectory, 0o755);
      const error = yield* writeRespondInfoFile(localRespondInfo).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "UnsafeWorkDirectory" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("呼び出しごとに一意な作業ディレクトリを作る", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
      const configProvider = ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory });
      const [first, second] = yield* Effect.all(
        [writeRespondInfoFile(localRespondInfo), writeRespondInfoFile(localRespondInfo)],
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider));

      expect(path.dirname(first)).not.toBe(path.dirname(second));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

/** 対応情報を書き出してから読み戻します。 */
function writeThenRead(
  respondInfo: RespondInfo,
): Effect.Effect<
  RespondInfo,
  PlatformError | Schema.SchemaError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
    const filePath = yield* writeRespondInfoFile(respondInfo).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory }),
      ),
    );
    return yield* readRespondInfoFile(filePath);
  });
}

describe("readRespondInfoFile", () => {
  it.effect("conversationがある対応情報を書き出して読み戻せる", () =>
    Effect.gen(function* () {
      expect(yield* writeThenRead(githubRespondInfo)).toEqual(githubRespondInfo);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("conversationがない対応情報を書き出して読み戻せる", () =>
    Effect.gen(function* () {
      expect(yield* writeThenRead(localRespondInfo)).toEqual(localRespondInfo);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("`context`がないJSONはSchemaErrorで失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const filePath = path.join(directory, "respond-info.json");
      // `context`で包まずに`pr`などを最上位に置いた、形の違うJSONを模倣します。
      yield* fs.writeFileString(filePath, JSON.stringify(githubRespondInfo.context));

      const error = yield* readRespondInfoFile(filePath).pipe(Effect.flip);
      expect(Schema.isSchemaError(error)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
