/**
 * 失敗の内容を、人間とモデルが読める文字列にまとめるモジュール。
 */

import { inspect } from "node:util";

/**
 * エラーから`cause`を辿った連鎖を、元のエラーから順に返します。
 * `cause`が循環している場合は、同じものが再び現れる手前で止めます。
 */
function causeChain(error: unknown, seen: ReadonlySet<unknown> = new Set()): readonly unknown[] {
  if (error == null || seen.has(error)) {
    return [] as const;
  }
  const cause = error instanceof Error ? error.cause : undefined;
  return [error, ...causeChain(cause, new Set([...seen, error]))] as const;
}

/** エラー1件を、`cause`を含めずに説明します。 */
function describeOne(error: unknown): string {
  if (error instanceof Error) {
    return error.message === "" ? error.name : `${error.name}: ${error.message}`;
  }
  return typeof error === "string" ? error : inspect(error);
}

/**
 * エラーと、その`cause`を辿った原因を、1つの文字列にまとめます。
 * `Effect.tryPromise`の失敗は汎用の`UnknownError`になり、
 * APIが返した失敗の内容は`cause`の側にあるためです。
 * 何も分からない場合も空文字列にはせず`unknown error`を返します。
 */
export function describeError(error: unknown): string {
  const description = causeChain(error).map(describeOne).join("\nCaused by: ");
  return description === "" ? "unknown error" : description;
}
