/**
 * レビュー関係のスキーマと型定義関連をまとめたモジュール。
 * 循環参照を避けるためにスキーマ関連はまとめたほうが良いことが多い。
 */

import { Schema, SchemaTransformation } from "effect";
import { valid as semverValid } from "semver";
import { PositiveIntSchema } from "./positive-int";

/** 入力が空文字や空白のみの場合に`undefined`扱いとして正規化するためのバリデーター。 */
export function pickNonBlank(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * 任意のスキーマを「マッチすればその値、しなければ`"unknown"`」に倒すラッパー。
 * 各バリエーションごとにバリデーションロジックを書き直さず、`Schema.is`で対象スキーマの判定を流用します。
 * 入力には`undefined`、空文字、空白のみも許容し、内部で`pickNonBlank`によって正規化します。
 */
function fallbackToUnknown<A extends string>(
  schema: Schema.Codec<A, string>,
): Schema.Codec<A | "unknown", string | undefined> {
  const isValid = Schema.is(schema);
  return Schema.UndefinedOr(Schema.String).pipe(
    Schema.decodeTo(
      Schema.toType(Schema.Union([schema, UnknownLiteral])),
      SchemaTransformation.transform<A | "unknown", string | undefined>({
        decode: (raw) => {
          const trimmed = pickNonBlank(raw);
          return trimmed != null && isValid(trimmed) ? trimmed : ("unknown" as const);
        },
        encode: (decoded) => (decoded === "unknown" ? undefined : decoded),
      }),
    ),
  );
}

/** 値が不明だった時はこれで埋めます。 */
export const UnknownLiteral = Schema.Literal("unknown");

/** 空ではない文字列、もしくは`"unknown"`。*/
export const NonEmptyStringOrUnknownSchema = fallbackToUnknown(Schema.NonEmptyString);

/**
 * GitのSHA形式かどうかを判定します。
 * 短縮7桁から完全40桁までの16進文字(大文字小文字どちらも可)を許容します。
 * 正規表現ではなく文字単位の線形走査で行うため、ReDoSの懸念がありません。
 */
function isSha(value: string): boolean {
  if (value.length < 7 || value.length > 40) {
    return false;
  }
  const charCodes = [...value].map((c) => c.charCodeAt(0));
  for (const c of charCodes) {
    const isDigit = c >= 0x30 && c <= 0x39;
    const isUpperHex = c >= 0x41 && c <= 0x46;
    const isLowerHex = c >= 0x61 && c <= 0x66;
    if (!(isDigit || isUpperHex || isLowerHex)) {
      return false;
    }
  }
  return true;
}

/**
 * SemVer形式かどうかを判定します。
 * 自前で正規表現や手書きパーサを書くと量指定子のバックトラック(ReDoS)や仕様の取りこぼしが起きやすいため、
 * Node.js本家でも使われている枯れたライブラリ`semver`に判定を委譲します。
 */
function isSemVer(value: string): boolean {
  return semverValid(value) !== null;
}

/** GitのSHA形式(短縮7桁から完全40桁の16進)。 */
export const ShaSchema = Schema.NonEmptyString.pipe(
  Schema.check(Schema.makeFilter(isSha, { description: "Git SHA (7-40 hex characters)" })),
);

/** GitのSHA形式、もしくは`"unknown"`。 */
export const ShaOrUnknownSchema = fallbackToUnknown(ShaSchema);

/** SemVerの形式。`1.2.3`を基本とし、プレリリース・ビルドメタデータも許容。 */
export const SemVerSchema = Schema.NonEmptyString.pipe(
  Schema.check(
    Schema.makeFilter(isSemVer, { description: "SemVer (MAJOR.MINOR.PATCH[-prerelease][+build])" }),
  ),
);

/** SemVerの形式、もしくは`"unknown"`。 */
export const SemVerOrUnknownSchema = fallbackToUnknown(SemVerSchema);

/** 実行環境。検出できない場合は`"unknown"`。 */
export const ExecutionSchema = Schema.Literals(["GitHub Actions", "Claude Code CLI", "unknown"]);

/** PR 番号は正の整数。 */
export const PrNumberSchema = PositiveIntSchema;

/** 差分の古い方を指す"LEFT"、新しい方を指す"RIGHT"。 */
export const DiffSideSchema = Schema.Literals(["LEFT", "RIGHT"]);

/**
 * レビューコメントの重要度レベル。
 * GitHub Alertの定義と合わせています。
 * スキーマレベルで順位はつけていませんが、
 * 重要度は左の方が高いです。
 *
 * - CAUTION: マージを止めるべき問題。REQUEST_CHANGESの根拠になる
 * - WARNING: 修正すべきだが、マージは止めない問題
 * - NOTE: 情報提供や軽い提案
 */
export const ReviewLevelSchema = Schema.Literals(["CAUTION", "WARNING", "NOTE"]);

/** サブエージェントと対応するタグ。 */
export const ReviewTagSchema = Schema.Literals([
  "code-quality",
  "dependency",
  "documentation",
  "performance",
  "security",
  "test",
]);

/** レビューのインラインコメントの入力スキーマ。 */
export const ReviewCommentSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  body: Schema.NonEmptyString,
  line: PositiveIntSchema,
  startLine: Schema.optionalKey(PositiveIntSchema),
  side: Schema.optionalKey(DiffSideSchema),
  level: ReviewLevelSchema,
  tags: Schema.Array(ReviewTagSchema),
});

/** トップレベルレビューの種別。 */
export const ReviewEventSchema = Schema.Literals(["APPROVE", "COMMENT", "REQUEST_CHANGES"]);

/**
 * Claude Securityプラグインでのスキャンの深さ。
 * プラグインのスキャンの`--effort`にそのまま渡します。
 */
export const ClaudeSecurityEffortSchema = Schema.Literals(["low", "medium", "high"]);

/**
 * Claude Securityでスキャンする変更。
 * Claude Securityはチェックアウトしているコードを読むので、チェックアウトを基準に指定します。
 *
 * - `base`: HEADと、HEADとそのコミットの共通の祖先との差分です。
 *   プラグインのスキャンの`--base`に渡します。
 * - `commit`: チェックアウトしているそのコミットと、その最初の親との差分です。
 *   プラグインのスキャンの`--commit`に渡します。
 */
export const ClaudeSecurityScanSchema = Schema.Union([
  Schema.Struct({ effort: ClaudeSecurityEffortSchema, base: Schema.NonEmptyString }),
  Schema.Struct({ effort: ClaudeSecurityEffortSchema, commit: ShaSchema }),
]);

export type ClaudeSecurityScan = typeof ClaudeSecurityScanSchema.Type;

/** 0以上の整数。 */
const NonNegativeIntSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Claude Securityでスキャンした時の、スキャンの深さと利用量。
 * スキャンにかかった分の利用量をレビューから辿れるように、フッターに表示します。
 *
 * - `version`: スキャンしたClaude Securityプラグインのバージョンです。
 * - `durationSeconds`: スキャンにかかった秒数です。
 * - `agentTokens`: スキャンのエージェントが使ったトークン数です。
 *   レビューする本体のセッションが使った分は含みません。
 */
export const ClaudeSecurityRunSchema = Schema.Struct({
  version: Schema.optionalKey(SemVerSchema),
  effort: ClaudeSecurityEffortSchema,
  durationSeconds: Schema.optionalKey(NonNegativeIntSchema),
  agentTokens: Schema.optionalKey(NonNegativeIntSchema),
});

/**
 * LLM が任意で渡すメタデータ。
 * LLM自身しか確実には知らない情報のみ入力を要求します。
 */
export const ReviewMetadataInputSchema = Schema.Struct({
  model: Schema.optionalKey(Schema.NonEmptyString),
  claudeSecurity: Schema.optionalKey(ClaudeSecurityRunSchema),
});

/**
 * レビュー実行中に発生した内部エラーの1件分。
 * `subject`は見出しに、`body`はその直下のMarkdownとしてそのまま展開されます。
 * スタックトレース等の生ログを載せる場合は呼び出し側でコードブロックで囲んでください。
 */
export const InternalErrorSchema = Schema.Struct({
  subject: Schema.NonEmptyString,
  body: Schema.NonEmptyString,
});

/** 内部エラーの配列。空配列も許容します(その場合はセクション自体を出力しません)。 */
export const InternalErrorsSchema = Schema.Array(InternalErrorSchema);

/**
 * レビュー投稿の全体の入力スキーマ。
 * `mergeBaseCommitId`は、レビューした差分の起点になった、PRのbaseとのマージベースのコミットです。
 * 取得できなかった場合は省かれ、次回のレビューでは判定を引き継ぎません。
 */
export const ReviewSubmissionSchema = Schema.Struct({
  owner: Schema.NonEmptyString,
  repo: Schema.NonEmptyString,
  prNumber: PrNumberSchema,
  headCommitId: ShaSchema,
  mergeBaseCommitId: Schema.optionalKey(ShaSchema),
  event: ReviewEventSchema,
  body: Schema.NonEmptyString,
  metadata: Schema.optionalKey(ReviewMetadataInputSchema),
  internalErrors: Schema.optionalKey(InternalErrorsSchema),
  comments: Schema.optionalKey(Schema.Array(ReviewCommentSchema)),
});

/** レビュー投稿の結果スキーマ。 */
export const ReviewSubmissionResultSchema = Schema.Struct({
  reviewId: PositiveIntSchema,
  htmlUrl: Schema.URLFromString,
});
