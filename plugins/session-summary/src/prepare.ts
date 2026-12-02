/**
 * 要約を書く前の準備として、
 * 現在のセッションのtranscriptを全文の記録のMarkdownに変換して作業ディレクトリへ書き出すモジュール。
 */

import { tmpdir } from "node:os";
import { Config, Data, Effect, FileSystem, Option, Path, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import {
  findTranscript,
  resolveSessionId,
  type InvalidSessionId,
  type MissingSessionId,
  type TranscriptNotFound,
} from "./locate-transcript";
import { hasConversation, renderTranscript } from "./render-transcript";
import { timestamp } from "./timestamp";
import { parseTranscript } from "./transcript";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "./work-directory";

const pluginName = "session-summary" as const;

/** 全文の記録を書き出すファイルの名前。 */
const transcriptFileName = "transcript.md" as const;

/** 要約を書き込むファイルの名前。 */
const summaryFileName = "summary.md" as const;

/** ツールの結果を記録する最大の文字数の既定値。 */
export const defaultToolResultLimit = 2000 as const;

/** transcriptから会話を1つも読み取れなかった場合の失敗。 */
export class EmptyTranscript extends Data.TaggedError("EmptyTranscript")<{
  readonly transcriptPath: string;
}> {
  override get message(): string {
    return (
      `no conversation is found in ${this.transcriptPath}. ` +
      "transcriptの形式が変わって読み取れなくなった可能性があります。"
    );
  }
}

/**
 * ツールの結果を記録する最大の文字数。
 * 環境変数`SESSION_SUMMARY_TOOL_RESULT_LIMIT`で変えられ、0にするとツールの結果を記録しません。
 * 未設定なら既定値を使い、0以上の整数でなければ失敗します。
 */
const toolResultLimit = Config.schema(
  Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0, {
      message: "SESSION_SUMMARY_TOOL_RESULT_LIMIT must be a non-negative integer",
    }),
  ),
  "SESSION_SUMMARY_TOOL_RESULT_LIMIT",
).pipe(Config.withDefault(defaultToolResultLimit));

/**
 * 作業ディレクトリの基点。
 * 環境変数`XDG_RUNTIME_DIR`が設定されていればその値を、
 * そうでなければOSの一時ディレクトリを使います。
 */
const personalWorkDir: Effect.Effect<string> = Config.NonEmptyString("XDG_RUNTIME_DIR").pipe(
  Effect.orElseSucceed(() => tmpdir()),
);

/** 準備の結果。スキルにJSONで渡します。 */
export interface PrepareResult {
  /** 全文の記録を書き出したファイルのパス。 */
  readonly transcriptPath: string;
  /** 要約を書き込むファイルのパス。このファイルはまだ作られていません。 */
  readonly summaryPath: string;
}

/** 準備の入力。 */
export interface PrepareOptions {
  /** 対象のセッションID。無ければ環境変数から決めます。 */
  readonly sessionId: Option.Option<string>;
  /** transcriptのファイルのパス。指定するとセッションIDから探しません。 */
  readonly transcript: Option.Option<string>;
}

/**
 * transcriptを全文の記録のMarkdownに変換して、作業ディレクトリへ書き出します。
 *
 * 作業ディレクトリは`$XDG_RUNTIME_DIR/coding-agent-work/session-summary/`の下に、
 * 呼び出しごとに作ります。
 * transcriptには秘密情報が含まれていることがあるので、
 * 他のユーザが読めないディレクトリとファイルにします。
 */
export function prepareSessionSummary(
  options: PrepareOptions,
): Effect.Effect<
  PrepareResult,
  | PlatformError
  | Config.ConfigError
  | MissingSessionId
  | InvalidSessionId
  | TranscriptNotFound
  | EmptyTranscript
  | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourcePath = Option.isSome(options.transcript)
      ? options.transcript.value
      : yield* findTranscript(yield* resolveSessionId(options.sessionId));
    const entries = parseTranscript(yield* fs.readFileString(sourcePath));
    if (!hasConversation(entries)) {
      return yield* new EmptyTranscript({ transcriptPath: sourcePath });
    }
    const markdown = renderTranscript(entries, { toolResultLimit: yield* toolResultLimit });
    const baseDirectory = yield* ensurePluginWorkDirectory(yield* personalWorkDir, pluginName);
    const workDirectory = yield* fs.makeTempDirectory({
      directory: baseDirectory,
      prefix: `${timestamp()}-`,
    });
    const transcriptPath = path.join(workDirectory, transcriptFileName);
    yield* fs.writeFileString(transcriptPath, markdown, { mode: 0o600 });
    return { transcriptPath, summaryPath: path.join(workDirectory, summaryFileName) };
  });
}
