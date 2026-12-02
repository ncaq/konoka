import { Effect, Exit } from "effect";
import { describe, expect, test } from "vitest";
import {
  InvalidPullRequestMessageError,
  parsePullRequestMessage,
} from "../src/pull-request-message";

describe("parsePullRequestMessage", () => {
  test.each([
    {
      label: "タイトルと本文",
      text: "feat: タイトル\n\n本文の1行目\n本文の2行目\n",
      expected: { title: "feat: タイトル", body: "本文の1行目\n本文の2行目" },
    },
    {
      label: "タイトルだけで改行なし",
      text: "feat: タイトル",
      expected: { title: "feat: タイトル", body: "" },
    },
    {
      label: "タイトルと空行だけ",
      text: "feat: タイトル\n\n\n",
      expected: { title: "feat: タイトル", body: "" },
    },
    {
      label: "本文の前の余分な空行と末尾の空白",
      text: "feat: タイトル\n\n\n本文\n\n  \n",
      expected: { title: "feat: タイトル", body: "本文" },
    },
    {
      label: "CRLFの改行",
      text: "feat: タイトル\r\n\r\n本文の1行目\r\n本文の2行目\r\n",
      expected: { title: "feat: タイトル", body: "本文の1行目\n本文の2行目" },
    },
    {
      label: "本文の最初の行のインデント",
      text: "feat: タイトル\n\n    code\n",
      expected: { title: "feat: タイトル", body: "    code" },
    },
    {
      label: "Markdownの見出し",
      text: "feat: タイトル\n\n# 概要\n\n本文\n",
      expected: { title: "feat: タイトル", body: "# 概要\n\n本文" },
    },
  ])("「$label」を分けられる", ({ text, expected }) => {
    expect(Effect.runSync(parsePullRequestMessage(text))).toEqual(expected);
  });

  test.each([
    { label: "空のファイル", text: "", reason: "the first line (title) is empty" },
    { label: "1行目が空白だけ", text: "  \n\n本文\n", reason: "the first line (title) is empty" },
    {
      label: "2行目が空行でない",
      text: "feat: タイトル\n本文\n",
      reason: "the second line must be empty to separate the title from the body",
    },
  ])("「$label」は失敗する", ({ text, reason }) => {
    const exit = Effect.runSyncExit(parsePullRequestMessage(text));
    expect(exit).toEqual(Exit.fail(new InvalidPullRequestMessageError({ reason })));
  });
});
