import { Effect, FileSystem, Terminal } from "effect";
import type { PlatformError } from "effect/PlatformError";

/**
 * メッセージファイルの内容を、加工せずにユーザ向けに表示します。
 *
 * コミットメッセージや、pull requestのタイトルと本文を、
 * ユーザが確認する対象そのままの形で見せるためのものです。
 * 色付けや折り返しをすると、確認する対象と表示が食い違うので、
 * 読み取った文字列をそのまま出力します。
 */
export function showEditmsg(
  messagePath: string,
): Effect.Effect<void, PlatformError, FileSystem.FileSystem | Terminal.Terminal> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const terminal = yield* Terminal.Terminal;
    const message = yield* fs.readFileString(messagePath);
    yield* terminal.display(message);
  });
}
