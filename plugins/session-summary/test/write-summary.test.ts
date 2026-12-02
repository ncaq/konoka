import { homedir } from "node:os";
import process from "node:process";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Path, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { describe, expect } from "vitest";
import { resolveOutputDirectory, writeSessionSummary } from "../src/write-summary";
import { makeStubPrettierDirectory, restorePathAfterEach } from "./fake-prettier";

/** 作業ディレクトリに要約と全文の記録を書き出し、それぞれのパスを返します。 */
function writeInputs(
  summary: string,
  transcript: string,
): Effect.Effect<
  { readonly summaryPath: string; readonly transcriptPath: string },
  PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workDirectory = yield* fs.makeTempDirectoryScoped();
    const summaryPath = path.join(workDirectory, "summary.md");
    const transcriptPath = path.join(workDirectory, "transcript.md");
    yield* fs.writeFileString(summaryPath, summary);
    yield* fs.writeFileString(transcriptPath, transcript);
    return { summaryPath, transcriptPath };
  });
}

describe("resolveOutputDirectory", () => {
  it.effect("既定は`~/Documents/current`", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const result = yield* resolveOutputDirectory.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
      );
      expect(result).toBe(path.join(homedir(), "Documents", "current"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { value: "/var/notes", expected: "/var/notes" },
    { value: "~", expected: homedir() },
    { value: "~/notes/claude", expected: `${homedir()}/notes/claude` },
  ])("`SESSION_SUMMARY_DIR`が`$value`なら`$expected`を使う", ({ value, expected }) =>
    Effect.gen(function* () {
      const result = yield* resolveOutputDirectory.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ SESSION_SUMMARY_DIR: value }),
        ),
      );
      expect(result).toBe(expected);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("writeSessionSummary", () => {
  restorePathAfterEach();

  it.effect("要約の下に全文の記録を続けて、タイムスタンプ付きのファイルへ書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // 空のディレクトリだけをPATHにして、整形せずに書き出させます。
      process.env["PATH"] = yield* fs.makeTempDirectoryScoped();
      const outputDirectory = path.join(yield* fs.makeTempDirectoryScoped(), "new", "dir");
      const { summaryPath, transcriptPath } = yield* writeInputs(
        "\n# 要約\n\n## 目的\n\n",
        "## 全文の記録\n\n本文\n",
      );
      const outputPath = yield* writeSessionSummary(summaryPath, transcriptPath).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ SESSION_SUMMARY_DIR: outputDirectory }),
        ),
      );

      expect(path.dirname(outputPath)).toBe(outputDirectory);
      expect(path.basename(outputPath)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-summary\.md$/,
      );
      expect(yield* fs.readFileString(outputPath)).toBe(
        "# 要約\n\n## 目的\n\n## 全文の記録\n\n本文\n",
      );
      // 全文の記録には秘密情報が含まれうるので、自分だけが読めるようにします。
      const info = yield* fs.stat(outputPath);
      expect(info.mode & 0o077).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prettierがあれば整形してから書き出す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stubDirectory = yield* makeStubPrettierDirectory(
        "#!/bin/sh\nprintf 'FORMATTED:'\ncat\n",
      );
      process.env["PATH"] = `${stubDirectory}:${process.env["PATH"] ?? ""}`;
      const outputDirectory = yield* fs.makeTempDirectoryScoped();
      const { summaryPath, transcriptPath } = yield* writeInputs("# 要約", "## 全文の記録");
      const outputPath = yield* writeSessionSummary(summaryPath, transcriptPath).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ SESSION_SUMMARY_DIR: outputDirectory }),
        ),
      );

      expect(yield* fs.readFileString(outputPath)).toBe("FORMATTED:# 要約\n\n## 全文の記録\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("要約が空なら何も書き出さずに失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outputDirectory = yield* fs.makeTempDirectoryScoped();
      const { summaryPath, transcriptPath } = yield* writeInputs(" \n\n", "## 全文の記録");
      const error = yield* writeSessionSummary(summaryPath, transcriptPath).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ SESSION_SUMMARY_DIR: outputDirectory }),
        ),
        Effect.flip,
      );

      expect(error).toMatchObject({ _tag: "EmptySummary", summaryPath });
      expect(yield* fs.readDirectory(outputDirectory)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
