/**
 * レビュー対応情報を1つのファイルへ書き出し、読み戻すモジュール。
 * 標準出力を汚さずにSKILL.mdへファイルパスだけを渡すために使います。
 */

import { tmpdir } from "node:os";
import { FileSystem, Path, Config, Effect, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { RespondContextSchema } from "./context-type";
import { ConversationSchema } from "./conversation";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "./work-directory";

/** レビュー対応情報。`conversation`はPRが特定できた場合のみ含まれます。 */
export const RespondInfoSchema = Schema.Struct({
  context: RespondContextSchema,
  conversation: Schema.optionalKey(ConversationSchema),
});

export type RespondInfo = typeof RespondInfoSchema.Type;

const RespondInfoJsonSchema = Schema.fromJsonString(RespondInfoSchema, { space: 2 });

const personalWorkDirectory = Config.NonEmptyString("RUNNER_TEMP").pipe(
  Config.orElse(() => Config.NonEmptyString("XDG_RUNTIME_DIR")),
  Effect.orElseSucceed(() => tmpdir()),
);

/** レビュー対応情報を1つのファイルへ書き込み、その絶対パスを返します。 */
export function writeRespondInfoFile(
  respondInfo: RespondInfo,
): Effect.Effect<
  string,
  PlatformError | Schema.SchemaError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const personalWorkDir = yield* personalWorkDirectory;
    const baseDirectory = yield* ensurePluginWorkDirectory(personalWorkDir, "misuzu");
    const workDirectory = yield* fs.makeTempDirectory({
      directory: baseDirectory,
      prefix: "respond-info-",
    });
    const filePath = path.join(workDirectory, "respond-info.json");
    const encoded = yield* Schema.encodeEffect(RespondInfoJsonSchema)(respondInfo);
    yield* fs.writeFileString(filePath, `${encoded}\n`);
    return filePath;
  });
}

/** `writeRespondInfoFile`が書き出したファイルを読み戻します。 */
export function readRespondInfoFile(
  filePath: string,
): Effect.Effect<RespondInfo, PlatformError | Schema.SchemaError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs.readFileString(filePath);
    return yield* Schema.decodeUnknownEffect(RespondInfoJsonSchema)(raw);
  });
}
