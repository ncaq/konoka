import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { EmptyTitleError, parsePullRequestMessage } from "../src/pull-request-message";

describe("parsePullRequestMessage", () => {
  it("1行目をタイトル、空行より後を本文にする", () => {
    expect(
      Effect.runSync(parsePullRequestMessage("feat: 機能を足します\n\n本文1行目\n本文2行目\n")),
    ).toEqual({ title: "feat: 機能を足します", body: "本文1行目\n本文2行目" });
  });

  it("本文の中の空行と行頭の空白は残す", () => {
    expect(
      Effect.runSync(parsePullRequestMessage("title\n\n段落1\n\n    code\n\n段落2\n")),
    ).toEqual({ title: "title", body: "段落1\n\n    code\n\n段落2" });
  });

  it("本文の先頭の行のインデントは残す", () => {
    expect(Effect.runSync(parsePullRequestMessage("title\n\n    code\n"))).toEqual({
      title: "title",
      body: "    code",
    });
  });

  it("タイトルだけなら本文は空になる", () => {
    expect(Effect.runSync(parsePullRequestMessage("title"))).toEqual({ title: "title", body: "" });
    expect(Effect.runSync(parsePullRequestMessage("title\n\n  \n"))).toEqual({
      title: "title",
      body: "",
    });
  });

  it("タイトルの直後に空行が無くても2行目以降を本文にする", () => {
    expect(Effect.runSync(parsePullRequestMessage("title\nbody\n"))).toEqual({
      title: "title",
      body: "body",
    });
  });

  it("CRLFの改行も行の区切りとして扱う", () => {
    expect(Effect.runSync(parsePullRequestMessage("title\r\n\r\nbody\r\n"))).toEqual({
      title: "title",
      body: "body",
    });
  });

  it("1行目が空なら`EmptyTitleError`で失敗する", () => {
    expect(Effect.runSync(Effect.flip(parsePullRequestMessage("\n\nbody\n")))).toBeInstanceOf(
      EmptyTitleError,
    );
    expect(Effect.runSync(Effect.flip(parsePullRequestMessage("")))).toBeInstanceOf(
      EmptyTitleError,
    );
  });
});
