/**
 * GitHub APIのint64の値をJavaScriptの`number`として扱うためのモジュール。
 * Octokitの型定義ではint64の値は`number | bigint`になっています。
 */

import { Data, Effect } from "effect";

/** int64の値が`number`で正確に表せる範囲に収まらない場合の失敗。 */
export class UnsafeInt64 extends Data.TaggedError("UnsafeInt64")<{
  readonly value: number | bigint;
}> {
  override get message(): string {
    return `int64 value is not a safe integer: ${String(this.value)}`;
  }
}

/**
 * int64の値を`number`に変換します。
 * 値が安全な整数の範囲に収まらない場合は失敗します。
 */
export function int64ToSafeInteger(value: number | bigint): Effect.Effect<number, UnsafeInt64> {
  // 範囲外の`bigint`は変換時に丸められても範囲外のままなので、変換後の値だけを検査すれば十分です。
  const converted = Number(value);
  return Number.isSafeInteger(converted)
    ? Effect.succeed(converted)
    : Effect.fail(new UnsafeInt64({ value }));
}
