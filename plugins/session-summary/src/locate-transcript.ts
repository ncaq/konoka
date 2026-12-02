/**
 * 現在のセッションのtranscriptのファイルを探すモジュール。
 *
 * transcriptは`<Claude Codeの設定ディレクトリ>/projects/<project>/<session-id>.jsonl`にあります。
 * `<project>`はセッションを開始したディレクトリから作られる名前ですが、
 * 作業中にサブディレクトリやworktreeへ移っていると今のディレクトリからは組み立てられないので、
 * 全てのプロジェクトのディレクトリからセッションIDで探します。
 */

import { homedir } from "node:os";
import { Config, Data, Effect, FileSystem, Option, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";

/** セッションIDが指定されておらず、環境変数からも分からない場合の失敗。 */
export class MissingSessionId extends Data.TaggedError("MissingSessionId") {
  override get message(): string {
    return (
      "session id is not specified. " +
      "セッションIDを引数で指定するか、Claude Codeのセッションの中で実行してください。"
    );
  }
}

/** セッションIDにファイル名として使えない文字が含まれている場合の失敗。 */
export class InvalidSessionId extends Data.TaggedError("InvalidSessionId")<{
  readonly sessionId: string;
}> {
  override get message(): string {
    return `invalid session id: ${JSON.stringify(this.sessionId)}`;
  }
}

/** セッションIDに対応するtranscriptが見つからない場合の失敗。 */
export class TranscriptNotFound extends Data.TaggedError("TranscriptNotFound")<{
  readonly sessionId: string;
  readonly projectsDirectory: string;
}> {
  override get message(): string {
    return `transcript of session ${this.sessionId} is not found in ${this.projectsDirectory}`;
  }
}

/**
 * セッションIDとして受け付ける形。
 * 今のClaude CodeのセッションIDはUUIDです。
 * パスの区切りや`..`でtranscriptのディレクトリの外を指せないように、文字の種類を絞ります。
 */
const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * 対象のセッションIDを決めます。
 *
 * 引数で指定されていればそれを使います。
 * スキルの埋め込みコマンドでは、Claude Codeが`${CLAUDE_SESSION_ID}`を置き換えて渡します。
 * 引数が無いか空の場合は、Claude Codeがコマンドの環境に設定する`CLAUDE_CODE_SESSION_ID`を使います。
 */
export function resolveSessionId(
  argument: Option.Option<string>,
): Effect.Effect<string, MissingSessionId | InvalidSessionId> {
  return Effect.gen(function* () {
    const fromArgument = Option.filter(argument, (value) => value.trim() !== "");
    const sessionId = Option.isSome(fromArgument)
      ? fromArgument.value.trim()
      : yield* Config.NonEmptyString("CLAUDE_CODE_SESSION_ID").pipe(
          Effect.mapError(() => new MissingSessionId()),
        );
    if (!sessionIdPattern.test(sessionId)) {
      return yield* new InvalidSessionId({ sessionId });
    }
    return sessionId;
  });
}

/**
 * Claude Codeの設定ディレクトリ。
 * 環境変数`CLAUDE_CONFIG_DIR`で変えられ、既定は`~/.claude`です。
 */
const claudeConfigDirectory: Effect.Effect<string, never, Path.Path> = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* Config.NonEmptyString("CLAUDE_CONFIG_DIR").pipe(
    Effect.orElseSucceed(() => path.join(homedir(), ".claude")),
  );
});

/**
 * セッションIDからtranscriptのファイルのパスを探します。
 *
 * 同じセッションIDのtranscriptが複数のプロジェクトにある場合は、
 * 最も新しく更新されたものを選びます。
 */
export function findTranscript(
  sessionId: string,
): Effect.Effect<string, PlatformError | TranscriptNotFound, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectsDirectory = path.join(yield* claudeConfigDirectory, "projects");
    const notFound = new TranscriptNotFound({ sessionId, projectsDirectory });
    const projects = yield* fs
      .readDirectory(projectsDirectory)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.fail(notFound)));
    const candidates = yield* Effect.forEach(projects, (project) =>
      Effect.gen(function* () {
        const candidate = path.join(projectsDirectory, project, `${sessionId}.jsonl`);
        const info = yield* fs
          .stat(candidate)
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
        return info?.type === "File"
          ? [{ path: candidate, modified: Option.getOrUndefined(info.mtime)?.getTime() ?? 0 }]
          : [];
      }),
    );
    const newest = candidates
      .flat()
      .sort((a, b) => b.modified - a.modified)
      .at(0);
    if (newest == null) {
      return yield* notFound;
    }
    return newest.path;
  });
}
