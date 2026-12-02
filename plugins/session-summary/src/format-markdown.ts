import { Console, Effect, Stream } from "effect";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

/**
 * prettierでMarkdownを整形します。
 *
 * `--stdin-filepath`に書き出し先のパスを渡すので、
 * 書き出し先に効くprettierの設定と`.prettierignore`がそのまま使われます。
 *
 * prettierの起動に失敗した場合や非0で終了した場合は、
 * 理由を標準エラー出力に書き出して、整形していないMarkdownを返します。
 * 整形は読みやすくするためのもので、
 * prettierが無い環境でも記録を残すという目的は果たせるからです。
 */
export function formatMarkdown(
  markdown: string,
  filePath: string,
): Effect.Effect<string, never, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const prettierProcess = yield* ChildProcess.make("prettier", ["--stdin-filepath", filePath], {
      stdin: Stream.make(new TextEncoder().encode(markdown)),
      stderr: "inherit",
    });
    const [formatted, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(prettierProcess.stdout)), prettierProcess.exitCode],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) {
      yield* Console.error(`prettier exited with code ${exitCode}. Writing without formatting.`);
      return markdown;
    }
    return formatted;
  }).pipe(
    Effect.scoped,
    Effect.catch((error) =>
      Console.error(`Failed to run prettier: ${error.message}. Writing without formatting.`).pipe(
        Effect.as(markdown),
      ),
    ),
  );
}
