/**
 * Claude Codeのセッションのtranscript(`~/.claude/projects/<project>/<session-id>.jsonl`)を読むモジュール。
 *
 * transcriptはClaude Codeの内部形式で、文書化されておらず、リリースの間で変わります。
 * そのため記録に必要なフィールドだけを緩く読み取り、
 * 知らない種類の行や読み取れない行は捨てます。
 * 未知のフィールドは無視されるので、フィールドが増えても読み取りは壊れません。
 */

import { Option, Schema } from "effect";

/** 真偽値のフラグ。古い形式で`null`が入っていても読めるようにします。 */
const FlagSchema = Schema.optionalKey(Schema.NullOr(Schema.Boolean));

/** 全ての行に付いていることのある、セッションの情報のフィールド。 */
const SessionFields = {
  timestamp: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  gitBranch: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  /** サブエージェントの会話の行です。今の形式では別のファイルに書かれます。 */
  isSidechain: FlagSchema,
} as const;

/** ユーザの発言の行。ツールの結果やスキルの本文の注入もこの種類です。 */
export const UserEntrySchema = Schema.Struct({
  type: Schema.Literal("user"),
  ...SessionFields,
  /** スキルの本文やシステムからの注入など、ユーザが入力したのではない発言です。 */
  isMeta: FlagSchema,
  /** コンテキストの圧縮で作られた要約です。 */
  isCompactSummary: FlagSchema,
  /**
   * 発言の出所。
   * 形が変わっても行ごと捨てられないように、ここでは読み取らずに`OriginSchema`で別に読み取ります。
   */
  origin: Schema.optionalKey(Schema.Unknown),
  message: Schema.Struct({
    content: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]),
  }),
});

export type UserEntry = typeof UserEntrySchema.Type;

/**
 * ユーザ側の発言の出所。
 * `kind`は、ユーザの入力なら`human`、
 * サブエージェントなどの他のエージェントからのメッセージなら`peer`、
 * バックグラウンドのタスクの通知なら`task-notification`です。
 */
export const OriginSchema = Schema.Struct({
  kind: Schema.String,
  from: Schema.optionalKey(Schema.String),
});

export type Origin = typeof OriginSchema.Type;

const decodeOrigin = Schema.decodeUnknownOption(OriginSchema);

/** ユーザ側の発言の出所を読み取ります。無いか読み取れない場合は`undefined`を返します。 */
export function parseOrigin(entry: UserEntry): Origin | undefined {
  return Option.getOrUndefined(decodeOrigin(entry.origin));
}

/** Claudeの応答の行。1つの応答の内容ブロックごとに別の行になります。 */
export const AssistantEntrySchema = Schema.Struct({
  type: Schema.Literal("assistant"),
  ...SessionFields,
  message: Schema.Struct({
    model: Schema.optionalKey(Schema.String),
    content: Schema.Array(Schema.Unknown),
  }),
});

export type AssistantEntry = typeof AssistantEntrySchema.Type;

/** コンテキストの圧縮などのシステムの出来事の行。 */
export const SystemEntrySchema = Schema.Struct({
  type: Schema.Literal("system"),
  ...SessionFields,
  subtype: Schema.optionalKey(Schema.String),
});

export type SystemEntry = typeof SystemEntrySchema.Type;

/** Claude Codeが自動で付けたセッションのタイトルの行。 */
export const AiTitleEntrySchema = Schema.Struct({
  type: Schema.Literal("ai-title"),
  aiTitle: Schema.String,
});

/** ユーザが`/rename`などで付けたセッションのタイトルの行。 */
export const CustomTitleEntrySchema = Schema.Struct({
  type: Schema.Literal("custom-title"),
  customTitle: Schema.String,
});

/** セッションの中で作ったり触ったりしたPRへのリンクの行。 */
export const PrLinkEntrySchema = Schema.Struct({
  type: Schema.Literal("pr-link"),
  prUrl: Schema.String,
});

/** 記録に使う種類の行。 */
export const TranscriptEntrySchema = Schema.Union([
  UserEntrySchema,
  AssistantEntrySchema,
  SystemEntrySchema,
  AiTitleEntrySchema,
  CustomTitleEntrySchema,
  PrLinkEntrySchema,
]);

export type TranscriptEntry = typeof TranscriptEntrySchema.Type;

const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(TranscriptEntrySchema));

/**
 * JSON Linesのtranscriptを、記録に使う種類の行の配列に読み取ります。
 * 空行、JSONとして壊れた行、知らない種類の行は捨てます。
 * transcriptは書き込みの途中で読まれることがあり、最後の行が壊れていることがあるためです。
 */
export function parseTranscript(jsonl: string): readonly TranscriptEntry[] {
  return jsonl.split("\n").flatMap((line) => {
    if (line.trim() === "") {
      return [];
    }
    return Option.match(decodeEntry(line), {
      onNone: () => [],
      onSome: (entry) => [entry],
    });
  });
}

/** テキストの内容ブロック。 */
export const TextBlockSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
});

/** 画像の内容ブロック。中身は記録しないので種類だけを読みます。 */
export const ImageBlockSchema = Schema.Struct({
  type: Schema.Literal("image"),
});

/** ツールの呼び出しの内容ブロック。 */
export const ToolUseBlockSchema = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: Schema.String,
  name: Schema.String,
  input: Schema.Unknown,
});

export type ToolUseBlock = typeof ToolUseBlockSchema.Type;

/** ツールの結果の内容ブロック。 */
export const ToolResultBlockSchema = Schema.Struct({
  type: Schema.Literal("tool_result"),
  tool_use_id: Schema.String,
  content: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])),
  is_error: FlagSchema,
});

export type ToolResultBlock = typeof ToolResultBlockSchema.Type;

/** 記録に使う種類の内容ブロック。思考の過程などの他の種類は記録しません。 */
export const ContentBlockSchema = Schema.Union([
  TextBlockSchema,
  ImageBlockSchema,
  ToolUseBlockSchema,
  ToolResultBlockSchema,
]);

export type ContentBlock = typeof ContentBlockSchema.Type;

const decodeBlock = Schema.decodeUnknownOption(ContentBlockSchema);

/** 内容ブロックの配列から、記録に使う種類のブロックだけを読み取ります。 */
export function parseContentBlocks(blocks: readonly unknown[]): readonly ContentBlock[] {
  return blocks.flatMap((block) =>
    Option.match(decodeBlock(block), {
      onNone: () => [],
      onSome: (decoded) => [decoded],
    }),
  );
}
