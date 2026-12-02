import { NodeServices } from "@effect/platform-node";
import { describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Path, Ref } from "effect";
import { Command } from "effect/cli";
import { expect } from "vitest";
import { sessionIdArgument, transcriptFlag } from "../src/cli-params";

/**
 * フラグや引数の定義だけを検証するため、
 * ハンドラがパース結果を`Ref`に書き込むだけの最小のコマンドを組み立てて実行します。
 */
function parseWith<const Config extends Command.Command.Config>(
  config: Config,
  args: readonly string[],
): Effect.Effect<Command.Command.Config.Infer<Config>, unknown, never> {
  return Effect.gen(function* () {
    const captured = yield* Ref.make<Option.Option<Command.Command.Config.Infer<Config>>>(
      Option.none(),
    );
    const command = Command.make("probe", config, (input) => Ref.set(captured, Option.some(input)));
    yield* Command.runWith(command, { version: "0.0.0", renderErrors: false })(args);
    const result = yield* Ref.get(captured);
    if (Option.isNone(result)) {
      return yield* Effect.die(new Error("handler was not invoked"));
    }
    return result.value;
  }).pipe(Effect.provide(NodeServices.layer));
}

describe("session-summary-prepareの引数", () => {
  const params = { sessionId: sessionIdArgument, transcript: transcriptFlag };

  it.effect("省略時はどちらも`Option.none`になる", () =>
    Effect.gen(function* () {
      const input = yield* parseWith(params, []);
      expect(Option.isNone(input.sessionId)).toBe(true);
      expect(Option.isNone(input.transcript)).toBe(true);
    }),
  );

  it.effect("セッションIDを指定するとその文字列を`Option.some`で受け取る", () =>
    Effect.gen(function* () {
      const input = yield* parseWith(params, ["bd828219-673a-4538-aa01-3741fe13cfe8"]);
      expect(input.sessionId).toEqual(Option.some("bd828219-673a-4538-aa01-3741fe13cfe8"));
    }),
  );

  it.effect("`--transcript`で存在するファイルを受け取る", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const transcript = path.join(directory, "session.jsonl");
      yield* fs.writeFileString(transcript, "");
      const input = yield* parseWith(params, ["--transcript", transcript]);
      expect(Option.map(input.transcript, (value) => path.resolve(value))).toEqual(
        Option.some(transcript),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("`--transcript`に存在しないファイルを渡すと失敗する", () =>
    Effect.gen(function* () {
      const exit = yield* parseWith(params, ["--transcript", "/nonexistent/session.jsonl"]).pipe(
        Effect.exit,
      );
      expect(exit._tag).toBe("Failure");
    }),
  );
});
