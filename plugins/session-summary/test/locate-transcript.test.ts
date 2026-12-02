import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Option, Path } from "effect";
import { describe, expect } from "vitest";
import { findTranscript, resolveSessionId } from "../src/locate-transcript";

const sessionId = "bd828219-673a-4538-aa01-3741fe13cfe8" as const;

describe("resolveSessionId", () => {
  it.effect("引数で指定されたセッションIDを使う", () =>
    Effect.gen(function* () {
      const result = yield* resolveSessionId(Option.some(sessionId)).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CODE_SESSION_ID: "from-env" }),
        ),
      );
      expect(result).toBe(sessionId);
    }),
  );

  it.effect("引数が空なら環境変数`CLAUDE_CODE_SESSION_ID`を使う", () =>
    Effect.gen(function* () {
      const result = yield* resolveSessionId(Option.some("  ")).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CODE_SESSION_ID: sessionId }),
        ),
      );
      expect(result).toBe(sessionId);
    }),
  );

  it.effect("引数も環境変数も無ければ失敗する", () =>
    Effect.gen(function* () {
      const error = yield* resolveSessionId(Option.none()).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "MissingSessionId" });
    }),
  );

  it.effect.each(["../etc/passwd", "a/b", ".hidden", "${CLAUDE_SESSION_ID}"])(
    "パスとして危険な`%s`は失敗する",
    (invalid) =>
      Effect.gen(function* () {
        const error = yield* resolveSessionId(Option.some(invalid)).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "InvalidSessionId", sessionId: invalid });
      }),
  );
});

describe("findTranscript", () => {
  it.effect("全てのプロジェクトのディレクトリからセッションIDで探す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDirectory = yield* fs.makeTempDirectoryScoped();
      const projects = path.join(configDirectory, "projects");
      yield* fs.makeDirectory(path.join(projects, "-home-user-other"), { recursive: true });
      yield* fs.makeDirectory(path.join(projects, "-home-user-project"), { recursive: true });
      const transcript = path.join(projects, "-home-user-project", `${sessionId}.jsonl`);
      yield* fs.writeFileString(transcript, "");
      const result = yield* findTranscript(sessionId).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CONFIG_DIR: configDirectory }),
        ),
      );
      expect(result).toBe(transcript);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("複数見つかった場合は最も新しく更新されたものを選ぶ", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDirectory = yield* fs.makeTempDirectoryScoped();
      const projects = path.join(configDirectory, "projects");
      const older = path.join(projects, "older", `${sessionId}.jsonl`);
      const newer = path.join(projects, "newer", `${sessionId}.jsonl`);
      yield* fs.makeDirectory(path.dirname(older), { recursive: true });
      yield* fs.makeDirectory(path.dirname(newer), { recursive: true });
      yield* fs.writeFileString(older, "");
      yield* fs.writeFileString(newer, "");
      yield* fs.utimes(older, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
      yield* fs.utimes(newer, new Date("2026-06-01T00:00:00Z"), new Date("2026-06-01T00:00:00Z"));
      const result = yield* findTranscript(sessionId).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CONFIG_DIR: configDirectory }),
        ),
      );
      expect(result).toBe(newer);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("見つからなければ失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDirectory = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(configDirectory, "projects", "project"), {
        recursive: true,
      });
      const error = yield* findTranscript(sessionId).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CONFIG_DIR: configDirectory }),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "TranscriptNotFound", sessionId });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("プロジェクトのディレクトリが無ければ失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const configDirectory = yield* fs.makeTempDirectoryScoped();
      const error = yield* findTranscript(sessionId).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ CLAUDE_CONFIG_DIR: configDirectory }),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "TranscriptNotFound" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
