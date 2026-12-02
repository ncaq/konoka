import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Option, Path, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { describe, expect } from "vitest";
import { prepareSessionSummary } from "../src/prepare";

const sessionId = "bd828219-673a-4538-aa01-3741fe13cfe8" as const;

/** 1行ずつのJSONにしてtranscriptのファイルを書き出し、そのパスを返します。 */
function writeTranscript(
  directory: string,
  lines: readonly unknown[],
): Effect.Effect<string, PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const transcriptPath = path.join(directory, `${sessionId}.jsonl`);
    yield* fs.writeFileString(transcriptPath, lines.map((line) => JSON.stringify(line)).join("\n"));
    return transcriptPath;
  });
}

/** ツールを1回呼んだだけの短い会話。 */
const conversation = [
  { type: "user", message: { content: "lsして" } },
  {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }],
    },
  },
  {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "secret.txt" }] },
  },
] as const;

/** 一時ディレクトリを`XDG_RUNTIME_DIR`にした設定を作ります。 */
function runtimeConfig(
  extra: Record<string, string> = {},
): Effect.Effect<
  ConfigProvider.ConfigProvider,
  PlatformError,
  FileSystem.FileSystem | Scope.Scope
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runtimeDirectory = yield* fs.makeTempDirectoryScoped();
    return ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtimeDirectory, ...extra });
  });
}

describe("prepareSessionSummary", () => {
  it.effect("全文の記録を作業ディレクトリへ書き出し、要約を書くパスを返す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const transcript = yield* writeTranscript(directory, conversation);
      const configProvider = yield* runtimeConfig();
      const result = yield* prepareSessionSummary({
        sessionId: Option.none(),
        transcript: Option.some(transcript),
      }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider));

      const workDirectory = path.dirname(result.transcriptPath);
      expect(path.basename(path.dirname(workDirectory))).toBe("session-summary");
      expect(path.basename(path.dirname(path.dirname(workDirectory)))).toBe("coding-agent-work");
      expect(path.basename(result.transcriptPath)).toBe("transcript.md");
      expect(result.summaryPath).toBe(path.join(workDirectory, "summary.md"));
      // 要約のファイルはClaudeが書くので、まだ作りません。
      expect(yield* fs.exists(result.summaryPath)).toBe(false);

      const markdown = yield* fs.readFileString(result.transcriptPath);
      expect(markdown.startsWith("## 全文の記録\n")).toBe(true);
      expect(markdown).toContain("lsして");
      expect(markdown).toContain("secret.txt");
      // transcriptには秘密情報が含まれうるので、自分だけが読めるようにします。
      const info = yield* fs.stat(result.transcriptPath);
      expect(info.mode & 0o077).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("セッションIDから見つけたtranscriptを使う", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDirectory = yield* fs.makeTempDirectoryScoped();
      const projectDirectory = path.join(configDirectory, "projects", "-home-user-project");
      yield* fs.makeDirectory(projectDirectory, { recursive: true });
      yield* writeTranscript(projectDirectory, conversation);
      const configProvider = yield* runtimeConfig({
        CLAUDE_CONFIG_DIR: configDirectory,
        CLAUDE_CODE_SESSION_ID: sessionId,
      });
      const result = yield* prepareSessionSummary({
        sessionId: Option.none(),
        transcript: Option.none(),
      }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider));

      expect(yield* fs.readFileString(result.transcriptPath)).toContain("lsして");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("`SESSION_SUMMARY_TOOL_RESULT_LIMIT`が0ならツールの結果を記録しない", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const transcript = yield* writeTranscript(directory, conversation);
      const configProvider = yield* runtimeConfig({ SESSION_SUMMARY_TOOL_RESULT_LIMIT: "0" });
      const result = yield* prepareSessionSummary({
        sessionId: Option.none(),
        transcript: Option.some(transcript),
      }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider));

      const markdown = yield* fs.readFileString(result.transcriptPath);
      expect(markdown).toContain("```bash\nls\n```");
      expect(markdown).not.toContain("secret.txt");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["-1", "abc", "1.5"])(
    "`SESSION_SUMMARY_TOOL_RESULT_LIMIT`が`%s`なら失敗する",
    (invalid) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        const transcript = yield* writeTranscript(directory, conversation);
        const configProvider = yield* runtimeConfig({ SESSION_SUMMARY_TOOL_RESULT_LIMIT: invalid });
        const error = yield* prepareSessionSummary({
          sessionId: Option.none(),
          transcript: Option.some(transcript),
        }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider), Effect.flip);
        expect(error).toMatchObject({ _tag: "ConfigError" });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("会話を1つも読み取れなければ失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const transcript = yield* writeTranscript(directory, [{ type: "ai-title", aiTitle: "t" }]);
      const configProvider = yield* runtimeConfig();
      const error = yield* prepareSessionSummary({
        sessionId: Option.none(),
        transcript: Option.some(transcript),
      }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configProvider), Effect.flip);
      expect(error).toMatchObject({ _tag: "EmptyTranscript", transcriptPath: transcript });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
