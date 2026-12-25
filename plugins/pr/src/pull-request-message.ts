import { Data, Effect } from "effect";

/** PRのタイトルと本文。 */
export interface PullRequestMessage {
  readonly title: string;
  readonly body: string;
}

/** `PULLREQ_EDITMSG`の1行目が空で、タイトルを取り出せないことを表します。 */
export class EmptyTitleError extends Data.TaggedError("EmptyTitleError") {
  override get message(): string {
    return "The first line of the pull request message is empty. Write the title there.";
  }
}

/**
 * `PULLREQ_EDITMSG`の内容をタイトルと本文に分けます。
 *
 * コミットメッセージと同じく、1行目がタイトルで、空行を挟んだ残りが本文です。
 * タイトルと本文の間の空行と、末尾の空白は取り除きます。
 * 本文の中の空行や行頭の空白は、Markdownとして意味を持つのでそのまま残します。
 */
export function parsePullRequestMessage(
  text: string,
): Effect.Effect<PullRequestMessage, EmptyTitleError> {
  const [firstLine = "", ...rest] = text.split(/\r?\n/);
  const title = firstLine.trim();
  if (title === "") {
    return Effect.fail(new EmptyTitleError());
  }
  const body = rest
    .join("\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
  return Effect.succeed({ title, body });
}
