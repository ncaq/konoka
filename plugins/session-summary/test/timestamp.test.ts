import { describe, expect, it } from "vitest";
import { timestamp } from "../src/timestamp";

describe("timestamp", () => {
  it("実行環境のタイムゾーンの時刻を、ファイル名に使える形にする", () => {
    // 実行環境のタイムゾーンに左右されないように、ローカル時刻で日時を作ります。
    expect(timestamp(new Date(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02T03-04-05");
  });
});
