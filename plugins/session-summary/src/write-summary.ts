/**
 * Claudeが書いた要約と全文の記録を1つのMarkdownにまとめて、出力先へ書き出すモジュール。
 */

import { homedir } from "node:os";
import { Config, Data, Effect, FileSystem, Option, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process";
import { formatMarkdown } from "./format-markdown";
import { timestamp } from "./timestamp";

/** 要約のファイルが空の場合の失敗。 */
export class EmptySummary extends Data.TaggedError("EmptySummary")<{
  readonly summaryPath: string;
}> {
  override get message(): string {
    return `summary is empty: ${this.summaryPath}`;
  }
}

/**
 * 出力先のディレクトリを決めます。
 *
 * 環境変数`SESSION_SUMMARY_DIR`があればそれを、無ければ`~/Documents/current`を使います。
 * Claude Codeの設定の`env`のようにシェルを通さずに渡された値でも使えるように、
 * 先頭の`~`はホームディレクトリに展開します。
 */
export const resolveOutputDirectory: Effect.Effect<string, never, Path.Path> = Effect.gen(
  function* () {
    const path = yield* Path.Path;
    const home = homedir();
    const configured = yield* Config.NonEmptyString("SESSION_SUMMARY_DIR").pipe(Effect.option);
    if (Option.isNone(configured)) {
      return path.join(home, "Documents", "current");
    }
    const value = configured.value;
    if (value === "~") {
      return home;
    }
    if (value.startsWith("~/")) {
      return path.join(home, value.slice(2));
    }
    return path.resolve(value);
  },
);

/**
 * 要約と全文の記録を結合して、出力先のディレクトリへ`<タイムスタンプ>-summary.md`として書き出し、
 * 書き出したファイルのパスを返します。
 *
 * 要約を先頭に置き、その下に全文の記録を続けます。
 * prettierがあれば整形します。
 * 全文の記録には秘密情報が含まれていることがあるので、
 * ファイルは自分だけが読み書きできる権限で作ります。
 * 既にあるファイルは上書きしません。
 */
export function writeSessionSummary(
  summaryPath: string,
  transcriptPath: string,
): Effect.Effect<
  string,
  PlatformError | EmptySummary,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const summary = (yield* fs.readFileString(summaryPath)).trim();
    if (summary === "") {
      return yield* new EmptySummary({ summaryPath });
    }
    const transcript = (yield* fs.readFileString(transcriptPath)).trim();
    const outputDirectory = yield* resolveOutputDirectory;
    yield* fs.makeDirectory(outputDirectory, { recursive: true, mode: 0o700 });
    const outputPath = path.join(outputDirectory, `${timestamp()}-summary.md`);
    const formatted = yield* formatMarkdown(`${summary}\n\n${transcript}\n`, outputPath);
    yield* fs.writeFileString(outputPath, formatted, { flag: "wx", mode: 0o600 });
    return outputPath;
  });
}
