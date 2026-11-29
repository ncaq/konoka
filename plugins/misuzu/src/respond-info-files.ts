/**
 * レビュー対応情報を個別ファイルへ書き出すモジュール。
 * 標準出力を汚さずにSKILL.mdへファイルパスだけを渡すために使います。
 */

import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { FileSystem, Path, Config, Effect, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { RespondContextSchema, type RespondContext } from "./context-type";
import { ConversationSchema, type Conversation } from "./conversation";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "./work-directory";

const AbsolutePathSchema = Schema.NonEmptyString.check(
  Schema.makeFilter((path) => isAbsolute(path), { description: "absolute file path" }),
);

export const RespondInfoFilePathsSchema = Schema.Struct({
  context: AbsolutePathSchema,
  conversation: Schema.optionalKey(AbsolutePathSchema),
});

export type RespondInfoFilePaths = typeof RespondInfoFilePathsSchema.Type;

/** レビュー対応情報。conversationはPRが特定できた場合のみ含まれます。 */
export interface RespondInfo {
  readonly context: RespondContext;
  readonly conversation?: Conversation;
}

const personalWorkDirectory = Config.NonEmptyString("RUNNER_TEMP").pipe(
  Config.orElse(() => Config.NonEmptyString("XDG_RUNTIME_DIR")),
  Effect.orElseSucceed(() => tmpdir()),
);

function encodeJson<A, I>(
  schema: Schema.Codec<A, I>,
  value: A,
): Effect.Effect<string, Schema.SchemaError> {
  return Schema.encodeEffect(Schema.fromJsonString(schema, { space: 2 }))(value).pipe(
    Effect.map((encoded) => `${encoded}\n`),
  );
}

/** レビュー対応情報を個別ファイルへ書き込み、各ファイルの絶対パスを返します。 */
export function writeRespondInfoFiles(
  respondInfo: RespondInfo,
): Effect.Effect<
  RespondInfoFilePaths,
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

    const context = path.join(workDirectory, "context.json");
    const conversationValue = respondInfo.conversation;
    const conversationPath = path.join(workDirectory, "conversation.json");

    yield* Effect.all(
      [
        encodeJson(RespondContextSchema, respondInfo.context).pipe(
          Effect.flatMap((encoded) => fs.writeFileString(context, encoded)),
        ),
        conversationValue == null
          ? Effect.void
          : encodeJson(ConversationSchema, conversationValue).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(conversationPath, encoded)),
            ),
      ],
      { concurrency: "unbounded" },
    );

    return yield* Schema.decodeUnknownEffect(RespondInfoFilePathsSchema)({
      context,
      ...(conversationValue == null ? {} : { conversation: conversationPath }),
    });
  });
}
