import { describe, expect, it } from "vitest";
import {
  parseContentBlocks,
  parseOrigin,
  parseTranscript,
  type UserEntry,
} from "../src/transcript";

describe("parseTranscript", () => {
  it("記録に使う種類の行を読み取る", () => {
    const jsonl = [
      JSON.stringify({ type: "user", message: { role: "user", content: "hello" } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } }),
      JSON.stringify({ type: "system", subtype: "compact_boundary" }),
      JSON.stringify({ type: "ai-title", aiTitle: "title" }),
      JSON.stringify({ type: "custom-title", customTitle: "custom" }),
      JSON.stringify({ type: "pr-link", prUrl: "https://github.com/ncaq/konoka/pull/1" }),
    ].join("\n");
    expect(parseTranscript(jsonl).map((entry) => entry.type)).toEqual([
      "user",
      "assistant",
      "system",
      "ai-title",
      "custom-title",
      "pr-link",
    ]);
  });

  it("空行と壊れた行と知らない種類の行を捨てる", () => {
    const jsonl = [
      "",
      JSON.stringify({ type: "api-request", body: {} }),
      '{"type":"user","message":{"content":"trunc',
      JSON.stringify({ type: "user", message: { content: "kept" } }),
      "   ",
    ].join("\n");
    const entries = parseTranscript(jsonl);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: "user", message: { content: "kept" } });
  });

  it("必要なフィールドの型が違う行を捨てる", () => {
    const jsonl = JSON.stringify({ type: "assistant", message: { content: "not an array" } });
    expect(parseTranscript(jsonl)).toEqual([]);
  });

  it("未知のフィールドがあっても読み取る", () => {
    const jsonl = JSON.stringify({
      type: "user",
      unknownField: { nested: true },
      timestamp: "2026-12-02T13:20:27.276Z",
      message: { content: "hello", extra: 1 },
    });
    expect(parseTranscript(jsonl)).toEqual([
      { type: "user", timestamp: "2026-12-02T13:20:27.276Z", message: { content: "hello" } },
    ]);
  });

  it("フラグが`null`の行も読み取る", () => {
    const jsonl = JSON.stringify({ type: "user", isMeta: null, message: { content: "hello" } });
    expect(parseTranscript(jsonl)).toHaveLength(1);
  });
});

describe("parseContentBlocks", () => {
  it("記録に使う種類のブロックだけを読み取る", () => {
    const blocks = parseContentBlocks([
      { type: "thinking", thinking: "", signature: "x" },
      { type: "text", text: "hello" },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
      { type: "tool_result", tool_use_id: "toolu_1", content: "file" },
      { type: "image", source: { type: "base64", data: "" } },
      { type: "tool_reference", tool_name: "Read" },
    ]);
    expect(blocks.map((block) => block.type)).toEqual(["text", "tool_use", "tool_result", "image"]);
  });
});

describe("parseOrigin", () => {
  const entry = (origin: unknown): UserEntry => ({
    type: "user",
    origin,
    message: { content: "" },
  });

  it("発言の出所を読み取る", () => {
    expect(parseOrigin(entry({ kind: "peer", from: "agent-1", body: "x" }))).toEqual({
      kind: "peer",
      from: "agent-1",
    });
  });

  it.each([
    { name: "出所が無い", origin: undefined },
    { name: "出所の形が違う", origin: { kind: 1 } },
    { name: "出所が`null`", origin: null },
  ])("「$name」場合は`undefined`を返す", ({ origin }) => {
    expect(parseOrigin(entry(origin))).toBeUndefined();
  });
});
