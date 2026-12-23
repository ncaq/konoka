import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Scope } from "effect";
import { FileSystem, Path, Terminal, Effect, Exit, Layer } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { describe, expect } from "vitest";
import { showEditmsg } from "../src/show-editmsg";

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

/**
 * スコープに紐づく一時ディレクトリにメッセージファイルを書き出してそのパスを返します。
 */
function writeMessageFile(
  content: string,
): Effect.Effect<string, PlatformError, FileSystem.FileSystem | Path.Path | Scope.Scope> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const messagePath = path.join(dir, "COMMIT_EDITMSG");
    yield* fs.writeFileString(messagePath, content);
    return messagePath;
  });
}

describe("showEditmsg", () => {
  it.effect("空行や箇条書きを含む複数行のメッセージを加工せずに全文表示する", () =>
    Effect.gen(function* () {
      const message = [
        "fix(commit): 確認の質問文を短くします",
        "",
        "質問文が長いと、",
        "モバイルアプリで改行が消えます。",
        "",
        "- 全文はコマンドの出力で見せます",
        "- 質問文にはタイトルと要約を入れます",
        "",
      ].join("\n");
      const messagePath = yield* writeMessageFile(message);
      const output: string[] = [];
      yield* showEditmsg(messagePath).pipe(Effect.provide(captureTerminal(output)));
      expect(output.join("")).toBe(message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("コードフェンス記号やエスケープシーケンスを含むメッセージも無加工のまま表示する", () =>
    Effect.gen(function* () {
      // 色付けや整形をする実装に変えると、確認する対象と表示が食い違います。
      // 記号をそのまま出力することをテストとして固定化します。
      const message = 'docs: 例を足します\n\n```bash\necho "\\033[31mred\\033[0m"\n```\n';
      const messagePath = yield* writeMessageFile(message);
      const output: string[] = [];
      yield* showEditmsg(messagePath).pipe(Effect.provide(captureTerminal(output)));
      expect(output.join("")).toBe(message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("末尾に改行が無いメッセージに改行を補わない", () =>
    Effect.gen(function* () {
      const message = "chore: 末尾に改行が無いタイトル";
      const messagePath = yield* writeMessageFile(message);
      const output: string[] = [];
      yield* showEditmsg(messagePath).pipe(Effect.provide(captureTerminal(output)));
      expect(output.join("")).toBe(message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("メッセージファイルが存在しなければ失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const output: string[] = [];
      const exit = yield* Effect.exit(
        showEditmsg(path.join(dir, "COMMIT_EDITMSG")).pipe(Effect.provide(captureTerminal(output))),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(output).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
