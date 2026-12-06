import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { describe, expect } from "vitest";
import { int64ToSafeInteger, UnsafeInt64 } from "../src/safe-integer";

describe("int64ToSafeInteger", () => {
  it.effect("安全な整数の`number`はそのまま返す", () =>
    Effect.gen(function* () {
      expect(yield* int64ToSafeInteger(42)).toBe(42);
      expect(yield* int64ToSafeInteger(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    }),
  );

  it.effect("安全な整数の範囲の`bigint`は`number`に変換する", () =>
    Effect.gen(function* () {
      expect(yield* int64ToSafeInteger(42n)).toBe(42);
      expect(yield* int64ToSafeInteger(BigInt(Number.MAX_SAFE_INTEGER))).toBe(
        Number.MAX_SAFE_INTEGER,
      );
    }),
  );

  it.effect("安全な整数の範囲を超える値は失敗する", () =>
    Effect.gen(function* () {
      for (const value of [
        BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        BigInt(Number.MAX_SAFE_INTEGER) + 2n,
        BigInt(Number.MIN_SAFE_INTEGER) - 1n,
        2 ** 53,
        1.5,
        Number.NaN,
      ] as const) {
        const exit = yield* Effect.exit(int64ToSafeInteger(value));
        expect(exit).toStrictEqual(Exit.fail(new UnsafeInt64({ value })));
      }
    }),
  );
});
