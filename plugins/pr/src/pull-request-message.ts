/**
 * `PULLREQ_EDITMSG`の内容をPRのタイトルと本文に分けるモジュール。
 */

import { Data, Effect } from "effect";

export interface PullRequestMessage {
  readonly title: string;
  readonly body: string;
}

/** `PULLREQ_EDITMSG`が「1行目がタイトル、空行を挟んで本文」の構造になっていないことを表します。 */
export class InvalidPullRequestMessageError extends Data.TaggedError(
  "InvalidPullRequestMessageError",
)<{
  readonly reason: string;
}> {
  override get message(): string {
    return `Invalid PULLREQ_EDITMSG: ${this.reason}`;
  }
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

/**
 * `PULLREQ_EDITMSG`の内容をタイトルと本文に分けます。
 *
 * 1行目をタイトル、空行を挟んだ残りを本文とします。
 * 本文の先頭の空行と末尾の空白は取り除きますが、
 * インデントしたコードブロックを壊さないように、
 * 本文の最初の行の行頭の空白は残します。
 *
 * 2行目が空行でない場合は、
 * タイトルと本文の区切りを取り違えている可能性が高いので、
 * 推測で補わずに失敗します。
 * `#`で始まる行は、Markdownの見出しなのでコメントとして取り除きません。
 */
export function parsePullRequestMessage(
  text: string,
): Effect.Effect<PullRequestMessage, InvalidPullRequestMessageError> {
  const [firstLine = "", ...rest] = text.replace(/\r\n/g, "\n").split("\n");
  const title = firstLine.trim();
  if (title === "") {
    return Effect.fail(
      new InvalidPullRequestMessageError({ reason: "the first line (title) is empty" }),
    );
  }
  const [separator, ...bodyLines] = rest;
  if (separator != null && !isBlank(separator)) {
    return Effect.fail(
      new InvalidPullRequestMessageError({
        reason: "the second line must be empty to separate the title from the body",
      }),
    );
  }
  const firstBodyLine = bodyLines.findIndex((line) => !isBlank(line));
  const body = firstBodyLine === -1 ? "" : bodyLines.slice(firstBodyLine).join("\n").trimEnd();
  return Effect.succeed({ title, body });
}
