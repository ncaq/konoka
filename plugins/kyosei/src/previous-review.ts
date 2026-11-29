/**
 * PRの`Conversation`から、過去のkyoseiレビューのうちフッターメタデータを復元できる最新のものを抽出するモジュール。
 * レビューはフェイルセーフとして少しでも違う場合は積極的に復元失敗とします。
 *
 * フッターはレビュー本文に書かれた文字列なので、PRに書き込める者なら誰でも同じ形のものを投稿できます。
 * 前回のレビューはレビューを省略して判定を引き継ぐ根拠になるので、
 * 今回レビューを投稿するのと同じ認証主体が投稿したレビューだけを候補にします。
 */

import { DateTime, Option, Result, Schema } from "effect";
import type { Conversation } from "./conversation";
import { MetadataSchema } from "./review-metadata";
import { parseFooterMetadata } from "./review-metadata-parser";

/**
 * 過去のkyoseiレビューを表すスキーマ。
 */
export const PreviousReviewSchema = Schema.Struct({
  reviewId: Schema.NonEmptyString,
  event: Schema.NonEmptyString,
  /** `submittedAt`はUTCの日時として保存して、ISO 8601文字列に戻します。 */
  submittedAt: Schema.DateTimeUtcFromString,
  metadata: MetadataSchema,
});

type ReviewCandidate = typeof PreviousReviewSchema.Type;

const decodeDateTimeUtc = Schema.decodeUnknownResult(Schema.DateTimeUtcFromString);

/**
 * 1件のreviewから候補を組み立てます。失敗時は`Option.none`を返します。
 * 他者が投稿したレビューは、フッターがあっても偽装の恐れがあるので候補にしません。
 */
function toCandidate(review: Conversation["reviews"][number]): Option.Option<ReviewCandidate> {
  if (!review.viewerDidAuthor) {
    return Option.none();
  }
  const metadata = parseFooterMetadata(review.body);
  const submittedAt = decodeDateTimeUtc(review.submittedAt);
  if (Option.isNone(metadata) || Result.isFailure(submittedAt)) {
    return Option.none();
  }
  return Option.some({
    reviewId: review.id,
    event: review.state,
    submittedAt: submittedAt.success,
    metadata: metadata.value,
  });
}

/**
 * conversationから、自分自身が投稿していてフッターメタデータを復元できる最新のkyoseiレビューを返します。
 * 候補がなければ`Option.none`。
 */
export function pickPreviousKyoseiReview(
  conversation: Conversation,
): Option.Option<typeof PreviousReviewSchema.Type> {
  return conversation.reviews.reduce<Option.Option<ReviewCandidate>>((acc, review) => {
    const candidate = toCandidate(review);
    if (Option.isNone(candidate)) {
      return acc;
    }
    if (
      Option.isNone(acc) ||
      DateTime.Order(candidate.value.submittedAt, acc.value.submittedAt) > 0
    ) {
      return candidate;
    }
    return acc;
  }, Option.none());
}
