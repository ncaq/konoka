import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { FileSystem, Path, Config, Effect, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ReviewContextSchema } from "./context-type";
import { ConversationSchema } from "./conversation";
import { IncrementalChangesetSchema } from "./incremental-changeset";
import { numberDiff } from "./numbered-patch";
import { type ReviewInfo, ReviewInfoFailureSchema } from "./review-info";
import {
  ClaudeSecurityScanSchema,
  ExecutionSchema,
  PrNumberSchema,
  SemVerSchema,
  ShaSchema,
  UnknownLiteral,
} from "./review-schema";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "./work-directory";

/**
 * レビューした差分を特定するコミット。
 * `mergeBaseCommitId`は差分の起点になったコミットで、取得に失敗した場合は省かれます。
 */
export const ChangesetMetadataSchema = Schema.Struct({
  headCommitId: ShaSchema,
  mergeBaseCommitId: Schema.optionalKey(ShaSchema),
});

export const PreviousReviewFileSchema = Schema.Struct({
  reviewId: Schema.NonEmptyString,
  event: Schema.NonEmptyString,
  submittedAt: Schema.DateTimeUtcFromString,
  metadata: Schema.Struct({
    commit: ShaSchema,
    mergeBase: Schema.Union([ShaSchema, UnknownLiteral]),
    pr: PrNumberSchema,
    kyoseiVersion: SemVerSchema,
    kyoseiActionVersion: Schema.Union([SemVerSchema, UnknownLiteral]),
    claudeCodeVersion: Schema.Union([SemVerSchema, UnknownLiteral]),
    model: Schema.NonEmptyString,
    execution: ExecutionSchema,
    runUrl: Schema.optionalKey(Schema.URLFromString),
  }),
});

const AbsolutePathSchema = Schema.NonEmptyString.pipe(
  Schema.check(Schema.makeFilter(isAbsolute, { description: "absolute file path" })),
);

/**
 * get-review-infoが標準出力へ書き出すパスJSON。
 * 取得に失敗した情報のキーは省かれ、`failures`に何が取れなかったのかと失敗の内容が入ります。
 * 差分は一部が欠けていても`patch`に書き出し、欠けた内容を`failures`に入れます。
 * 失敗が無い場合は`failures`自体を省きます。
 */
export const ReviewInfoFilePathsSchema = Schema.Struct({
  context: AbsolutePathSchema,
  patch: Schema.optionalKey(AbsolutePathSchema),
  commits: Schema.optionalKey(AbsolutePathSchema),
  changesetMetadata: Schema.optionalKey(AbsolutePathSchema),
  conversation: Schema.optionalKey(AbsolutePathSchema),
  previousReview: Schema.optionalKey(AbsolutePathSchema),
  incrementalChangeset: Schema.optionalKey(AbsolutePathSchema),
  claudeSecurity: Schema.optionalKey(AbsolutePathSchema),
  failures: Schema.optionalKey(Schema.NonEmptyArray(ReviewInfoFailureSchema)),
} as const);

export type ReviewInfoFilePaths = typeof ReviewInfoFilePathsSchema.Type;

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

/** レビュー情報を個別ファイルへ書き込み、各ファイルの絶対パスを返します。 */
export function writeReviewInfoFiles(
  reviewInfo: ReviewInfo,
): Effect.Effect<
  ReviewInfoFilePaths,
  PlatformError | Schema.SchemaError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const personalWorkDir = yield* personalWorkDirectory;
    const baseDirectory = yield* ensurePluginWorkDirectory(personalWorkDir, "kyosei");
    const workDirectory = yield* fs.makeTempDirectory({
      directory: baseDirectory,
      prefix: "review-info-",
    });

    const context = path.join(workDirectory, "context.json");
    const diffValue = reviewInfo.diff;
    const patch = path.join(workDirectory, "changeset.patch");
    const commitLogValue = reviewInfo.commitLog;
    const commits = path.join(workDirectory, "commits.log");
    const headCommitId = reviewInfo.headCommitId;
    const mergeBaseCommitId = reviewInfo.mergeBaseCommitId;
    const changesetMetadata = path.join(workDirectory, "changeset-metadata.json");
    const conversationValue = reviewInfo.conversation;
    const conversationPath = path.join(workDirectory, "conversation.json");
    const previousReviewValue = reviewInfo.previousReview;
    const previousReviewPath = path.join(workDirectory, "previous-review.json");
    const incrementalChangesetValue = reviewInfo.incrementalChangeset;
    const incrementalChangesetPath = path.join(workDirectory, "incremental-changeset.json");
    const claudeSecurityValue = reviewInfo.claudeSecurity;
    const claudeSecurityPath = path.join(workDirectory, "claude-security.json");

    yield* Effect.all(
      [
        encodeJson(ReviewContextSchema, reviewInfo.context).pipe(
          Effect.flatMap((encoded) => fs.writeFileString(context, encoded)),
        ),
        // レビュワーが`Read`ツールの表示する行番号と取り違えないよう、
        // hunk内の各行にファイル自体の行番号を前置して書き出します。
        diffValue == null ? Effect.void : fs.writeFileString(patch, numberDiff(diffValue)),
        commitLogValue == null ? Effect.void : fs.writeFileString(commits, commitLogValue.log),
        headCommitId == null
          ? Effect.void
          : encodeJson(ChangesetMetadataSchema, {
              headCommitId,
              ...(mergeBaseCommitId == null ? {} : { mergeBaseCommitId }),
            } as const).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(changesetMetadata, encoded)),
            ),
        conversationValue == null
          ? Effect.void
          : encodeJson(ConversationSchema, conversationValue).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(conversationPath, encoded)),
            ),
        previousReviewValue == null
          ? Effect.void
          : encodeJson(PreviousReviewFileSchema, previousReviewValue).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(previousReviewPath, encoded)),
            ),
        incrementalChangesetValue == null
          ? Effect.void
          : encodeJson(IncrementalChangesetSchema, incrementalChangesetValue).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(incrementalChangesetPath, encoded)),
            ),
        claudeSecurityValue == null
          ? Effect.void
          : encodeJson(ClaudeSecurityScanSchema, claudeSecurityValue).pipe(
              Effect.flatMap((encoded) => fs.writeFileString(claudeSecurityPath, encoded)),
            ),
      ] as const,
      { concurrency: "unbounded" } as const,
    );

    return yield* Schema.decodeUnknownEffect(ReviewInfoFilePathsSchema)({
      context,
      ...(diffValue == null ? {} : { patch }),
      ...(commitLogValue == null ? {} : { commits }),
      ...(headCommitId == null ? {} : { changesetMetadata }),
      ...(conversationValue == null ? {} : { conversation: conversationPath }),
      ...(previousReviewValue == null ? {} : { previousReview: previousReviewPath }),
      ...(incrementalChangesetValue == null
        ? {}
        : { incrementalChangeset: incrementalChangesetPath }),
      ...(claudeSecurityValue == null ? {} : { claudeSecurity: claudeSecurityPath }),
      ...(reviewInfo.failures.length === 0 ? {} : { failures: reviewInfo.failures }),
    } as const);
  });
}
