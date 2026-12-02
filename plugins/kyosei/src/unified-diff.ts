/**
 * unified diffを解析するモジュール。
 * `git diff`やGitHub APIが返す生のdiffと、
 * get-review-infoが書き出す行番号付きのdiffの両方を扱います。
 *
 * 文法はparser-tsのパーサコンビネータで入力全体に対して記述しています。
 * 構造(`DiffFile`)だけでなく、元の文字列を復元できる文書木(`DiffDocument`)も返すため、
 * 行番号付きパッチの生成(`numbered-patch.ts`)はこの文書木を描画し直すだけで済みます。
 * レビューコメントの行番号検証(`review-comment-lines.ts`)は構造の方を使います。
 */

import { Array as Arr, Chunk, Option } from "effect";
import * as E from "fp-ts/Either";
import * as O from "fp-ts/Option";
import { pipe } from "fp-ts/function";
import * as PR from "parser-ts/ParseResult";
import * as P from "parser-ts/Parser";
import { type Stream, stream } from "parser-ts/Stream";
import * as C from "parser-ts/char";

// 構造。

/**
 * hunk内の1行。
 * 文脈行は旧・新の両方、追加行は新、削除行は旧の行番号だけを持ちます。
 * `content`は先頭の` `/`+`/`-`を除いた本文です。
 */
export type DiffLine =
  | {
      readonly kind: "context";
      readonly content: string;
      readonly oldLine: number;
      readonly newLine: number;
    }
  | { readonly kind: "add"; readonly content: string; readonly newLine: number }
  | { readonly kind: "delete"; readonly content: string; readonly oldLine: number };

/** hunkヘッダ`@@ -a[,b] +c[,d] @@`の数値部分。 */
export interface HunkHeader {
  readonly oldStart: number;
  /** `@@ -1 +1 @@`のように省略された場合は1。 */
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
}

/** 1つのhunk。 */
export interface DiffHunk extends HunkHeader {
  /** `@@ ... @@`行全体(末尾の関数名ヒントを含む)。 */
  readonly header: string;
  readonly lines: readonly DiffLine[];
}

/** ファイルの中身の差分。バイナリにはhunkがありません。 */
export type FileContent =
  | { readonly kind: "text"; readonly hunks: readonly DiffHunk[] }
  | { readonly kind: "binary" };

/**
 * 1ファイル分の差分。
 * `path`はGitHubがレビューコメントの`path`として扱うパスで、
 * 削除ファイルでは旧パス、それ以外では新パスです。
 * `a/` `b/`のプレフィクスとクォートは除去済みです。
 */
export type DiffFile =
  | { readonly kind: "added"; readonly path: string; readonly content: FileContent }
  | { readonly kind: "deleted"; readonly path: string; readonly content: FileContent }
  | { readonly kind: "modified"; readonly path: string; readonly content: FileContent }
  | {
      readonly kind: "renamed";
      readonly oldPath: string;
      readonly path: string;
      readonly content: FileContent;
    };

/**
 * 入力の形式。
 * `numbered`はhunk内の各行の先頭に`numberDiff`が付けた行番号があるものとして、
 * それを読み飛ばしてから分類します。
 */
export type DiffFormat = "raw" | "numbered";

// 文書木。構造に加えて元の文字列を保持します。

/** hunk内の本文1行と、行番号を除いた元の行(先頭のマーカーを含む)。 */
export type DocumentLine = DiffLine & { readonly raw: string };

/** hunk本文の1行。本文行か、`\ No newline at end of file`の印のどちらかです。 */
export type HunkBodyLine = DocumentLine | { readonly kind: "noNewline"; readonly raw: string };

/** hunkヘッダ行とその本文。 */
export interface DocumentHunk extends HunkHeader {
  /** `@@ ... @@`行全体。 */
  readonly header: string;
  readonly lines: readonly HunkBodyLine[];
}

/**
 * hunkより前にあるファイル単位のヘッダ行1つ。解釈結果と元の行を持ちます。
 * `oldPath`/`newPath`行の`path`が`none`なのは`/dev/null`、つまりそちら側にファイルが無い場合です。
 */
export type HeaderLine =
  | {
      readonly kind: "fileStart";
      readonly raw: string;
      readonly oldPath: Option.Option<string>;
      readonly newPath: Option.Option<string>;
    }
  | { readonly kind: "oldPath"; readonly raw: string; readonly path: Option.Option<string> }
  | { readonly kind: "newPath"; readonly raw: string; readonly path: Option.Option<string> }
  | { readonly kind: "renameFrom"; readonly raw: string; readonly path: string }
  | { readonly kind: "renameTo"; readonly raw: string; readonly path: string }
  | { readonly kind: "binary"; readonly raw: string }
  | { readonly kind: "other"; readonly raw: string };

/** 1ファイル分の文書木。 */
export interface DocumentFile {
  readonly headers: readonly HeaderLine[];
  readonly hunks: readonly DocumentHunk[];
}

/** diff全体の文書木。元の文字列を復元できます。 */
export interface DiffDocument {
  readonly files: readonly DocumentFile[];
  /** 入力が改行で終わっていたか。 */
  readonly trailingNewline: boolean;
}

// 文字単位の基本パーサ。

/**
 * 改行までの文字列。改行自体も消費します。
 * CRLFの`\r`は行の一部にしません。
 * 入力は`parseDiffDocument`で必ず改行終端に正規化されるため、改行の無い行は失敗にします。
 *
 * diffの大半は本文行なので、ここだけはライブラリの`item`と同じ層の基本パーサとして直接書いています。
 * `C.many(C.notChar("\n"))`で1文字ずつ組み立てると、数MBのdiffで秒単位の差が出るためです。
 */
const restOfLine: P.Parser<C.Char, string> = (input: Stream<C.Char>) => {
  const { buffer, cursor } = input;
  const end = buffer.indexOf("\n", cursor);
  if (end < 0) {
    return PR.error(input, ["line terminated by newline"]);
  }
  const line = buffer.slice(cursor, end).join("");
  return PR.success(line.endsWith("\r") ? line.slice(0, -1) : line, stream(buffer, end + 1), input);
};

/**
 * 固定の文字列。`S.string`と同じく、一致すればその文字列を返します。
 *
 * `restOfLine`と同じ理由で基本パーサとして直接書いています。
 * `S.string`は1文字ごとにパーサを連結するので、
 * ヘッダ行ごとに複数の候補を試すと、
 * 数千ファイルのdiffで連結の固定費が秒単位になるためです。
 */
function literal(text: string): P.Parser<C.Char, string> {
  const chars = text.split("");
  return (input: Stream<C.Char>) => {
    const { buffer, cursor } = input;
    return chars.every((char, index) => buffer[cursor + index] === char)
      ? PR.success(text, stream(buffer, cursor + chars.length), input)
      : PR.error(input, [JSON.stringify(text)]);
  };
}

/**
 * 行内で`predicate`を満たす1文字以上の並び。改行は含めません。
 * `C.many1`と同じ結果を、`literal`と同じ理由で1文字ずつ連結せずに読みます。
 * 入力全体を切り出すと呼ぶたびに入力の長さの時間がかかるので、
 * 現在の行だけを切り出して調べます。
 */
function charsWhile1(
  predicate: (char: C.Char) => boolean,
  expected: string,
): P.Parser<C.Char, string> {
  return (input: Stream<C.Char>) => {
    const { buffer, cursor } = input;
    const lineEnd = buffer.indexOf("\n", cursor);
    const line = buffer.slice(cursor, lineEnd < 0 ? buffer.length : lineEnd);
    const found = line.findIndex((char) => !predicate(char));
    const chars = found < 0 ? line : line.slice(0, found);
    return chars.length === 0
      ? PR.error(input, [expected])
      : PR.success(chars.join(""), stream(buffer, cursor + chars.length), input);
  };
}

/**
 * 1行を`parser`で解釈し、その行の元の文字列を`raw`として添えます。
 * `parser`は改行まで含めてちょうど1行を消費するものに限ります。
 *
 * 先に行全体を先読みしてから解釈すると、
 * 解釈に失敗する候補を試すたびに行を切り出すことになるので、
 * 成功した時だけ消費した範囲から`restOfLine`と同じ形で切り出します。
 */
function withRaw<A>(parser: P.Parser<C.Char, A>): P.Parser<C.Char, { raw: string; value: A }> {
  return (input: Stream<C.Char>) => {
    const result = parser(input);
    if (E.isLeft(result)) {
      return result;
    }
    const { value, next } = result.right;
    const line = input.buffer.slice(input.cursor, next.cursor - 1).join("");
    const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
    return PR.success({ raw, value }, next, input);
  };
}

/**
 * `parser`の結果を`f`で変換し、`none`になった場合は失敗します。
 * `P.chain`で`P.succeed`と`P.fail`に振り分けるのと同じ結果になります。
 *
 * `P.chain`はパーサを連結するたびに固定費がかかり、
 * hunk本文の行ごとに使うと数万行のdiffで秒単位になるので、
 * `withRaw`と同じく基本パーサとして直接書いています。
 */
function filterMap<A, B>(
  f: (value: A) => Option.Option<B>,
): (parser: P.Parser<C.Char, A>) => P.Parser<C.Char, B> {
  return (parser) => (input: Stream<C.Char>) => {
    const result = parser(input);
    if (E.isLeft(result)) {
      return result;
    }
    const { value, next } = result.right;
    const mapped = f(value);
    return Option.isNone(mapped) ? PR.error(next) : PR.success(mapped.value, next, input);
  };
}

/** `parser`が先読みで成功する位置では失敗します。否定先読み。 */
function notFollowedBy<A>(parser: P.Parser<C.Char, A>): P.Parser<C.Char, void> {
  return pipe(
    P.optional(P.lookAhead(parser)),
    P.chain((found) => (O.isSome(found) ? P.fail<C.Char, void>() : P.succeed(undefined))),
  );
}

/** 符号なし10進整数。hunkヘッダの数値に符号は付かないので、負号も受け付ける`S.int`は使いません。 */
const unsignedInt: P.Parser<C.Char, number> = pipe(
  charsWhile1((char) => "0" <= char && char <= "9", "a digit"),
  P.map((digits) => Number.parseInt(digits, 10)),
);

// hunkヘッダ。

/** hunkヘッダの`start[,count]`。countの省略時は1。 */
const hunkRange: P.Parser<C.Char, { readonly start: number; readonly count: number }> = pipe(
  unsignedInt,
  P.bindTo("start"),
  P.bind("count", () =>
    pipe(
      C.char(","),
      P.apSecond(unsignedInt),
      P.alt(() => P.succeed<C.Char, number>(1)),
    ),
  ),
);

/** `@@ -a[,b] +c[,d] @@`の数値部分。末尾の関数名ヒントは読みません。 */
const hunkHeaderNumbers: P.Parser<C.Char, HunkHeader> = pipe(
  literal("@@ -"),
  P.apSecond(hunkRange),
  P.bindTo("older"),
  P.apFirst(literal(" +")),
  P.bind("newer", () => hunkRange),
  P.apFirst(literal(" @@")),
  P.map(({ older, newer }) => ({
    oldStart: older.start,
    oldLines: older.count,
    newStart: newer.start,
    newLines: newer.count,
  })),
);

/** hunkヘッダ行。数値部分と行全体を返します。 */
const hunkHeaderLine: P.Parser<C.Char, { raw: string; value: HunkHeader }> = withRaw(
  pipe(hunkHeaderNumbers, P.apFirst(restOfLine)),
);

/** hunkヘッダ行なら数値部分を返します。 */
export function parseHunkHeader(line: string): Option.Option<HunkHeader> {
  const result = hunkHeaderLine(stream(`${line}\n`.split(""), 0));
  return E.isRight(result) ? Option.some(result.right.value.value) : Option.none();
}

// ファイルヘッダのパス。

const textDecoder = new TextDecoder();

/** 8進数字。 */
const octalDigit: P.Parser<C.Char, number> = pipe(
  C.oneOf("01234567"),
  P.map((digit) => Number.parseInt(digit, 8)),
);

/** `\ooo`形式の8進エスケープ1バイト分。 */
const octalEscape: P.Parser<C.Char, number[]> = pipe(
  octalDigit,
  P.bindTo("first"),
  P.bind("second", () => octalDigit),
  P.bind("third", () => octalDigit),
  P.map(({ first, second, third }) => [first * 64 + second * 8 + third]),
);

/** 1文字エスケープの文字と、それが表すバイト。任意の文字で引くので`Map`にしています。 */
const simpleEscapeBytes: ReadonlyMap<string, number> = new Map([
  ['"', 0x22],
  ["\\", 0x5c],
  ["a", 0x07],
  ["b", 0x08],
  ["f", 0x0c],
  ["n", 0x0a],
  ["r", 0x0d],
  ["t", 0x09],
  ["v", 0x0b],
]);

/** `\n`や`\"`のような1文字エスケープ。 */
const simpleEscape: P.Parser<C.Char, number[]> = pipe(
  P.item<C.Char>(),
  P.chain((c) => {
    const byte = simpleEscapeBytes.get(c);
    return byte == null ? P.fail<C.Char, number[]>() : P.succeed([byte]);
  }),
);

/**
 * クォート内の1要素。
 * エスケープはバイト列として、そのままの文字はUTF-16のコード単位1つとして持ちます。
 * 入力は`split("")`でコード単位に分割されているため、
 * サロゲートペアの文字は2つの`text`要素に分かれて届きます。
 * ここでコード単位ごとにUTF-8へ変換すると孤立サロゲートになって壊れるので、
 * 文字列は文字列のまま連結し、バイト列だけをまとめてデコードします。
 */
type QuotedPiece =
  | { readonly kind: "bytes"; readonly bytes: readonly number[] }
  | { readonly kind: "text"; readonly text: string };

const quotedPiece: P.Parser<C.Char, QuotedPiece> = pipe(
  C.char("\\"),
  P.apSecond(
    pipe(
      octalEscape,
      P.alt(() => simpleEscape),
    ),
  ),
  P.map((bytes): QuotedPiece => ({ kind: "bytes", bytes })),
  P.alt(() =>
    pipe(
      C.notOneOf('"\n'),
      P.map((text): QuotedPiece => ({ kind: "text", text })),
    ),
  ),
);

/** 連続するバイト列はまとめてUTF-8としてデコードし、文字列はそのまま繋ぎます。 */
function joinQuotedPieces(pieces: readonly QuotedPiece[]): string {
  let result = "";
  let pendingBytes: number[] = [];
  const flush = (): void => {
    if (pendingBytes.length > 0) {
      result += textDecoder.decode(Uint8Array.from(pendingBytes));
      pendingBytes = [];
    }
  };
  for (const piece of pieces) {
    switch (piece.kind) {
      case "bytes": {
        pendingBytes.push(...piece.bytes);
        break;
      }
      case "text": {
        flush();
        result += piece.text;
        break;
      }
    }
  }
  flush();
  return result;
}

/**
 * gitの`core.quotePath`形式でクォートされたパス。
 * 既定では非ASCIIは8進エスケープのバイト列で来ますが、
 * `core.quotePath=false`では`"`や制御文字だけがエスケープされ非ASCIIはそのまま入ります。
 */
const quotedPath: P.Parser<C.Char, string> = pipe(
  C.char('"'),
  P.apSecond(P.many(quotedPiece)),
  P.apFirst(C.char('"')),
  P.map(joinQuotedPieces),
);

/** クォートなしのパス。GNU diff形式のタブ以降(タイムスタンプ)は読みません。 */
const plainPath: P.Parser<C.Char, string> = charsWhile1((char) => char !== "\t", "a path");

/** `/dev/null`は存在しないファイルを表すため`none`。 */
const devNull: P.Parser<C.Char, Option.Option<string>> = pipe(
  literal("/dev/null"),
  P.map(() => Option.none()),
);

/** `--- `/`+++ `の後ろ、または`rename from `/`rename to `の後ろのパス。 */
const headerPath: P.Parser<C.Char, Option.Option<string>> = pipe(
  devNull,
  P.alt(() => pipe(quotedPath, P.map(Option.some))),
  P.alt(() => pipe(plainPath, P.map(Option.some))),
);

/** 先頭の`a/`や`b/`のようなプレフィクスを1回だけ取り除きます。 */
function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** `lead`で始まり、パスの後ろに何が続いても行末まで読み飛ばす行。 */
function pathLine(lead: string, prefix: string): P.Parser<C.Char, Option.Option<string>> {
  return pipe(
    literal(lead),
    P.apSecond(headerPath),
    P.apFirst(restOfLine),
    P.map(Option.map((path) => stripPrefix(path, prefix))),
  );
}

/** `diff --git`行から読み取った新旧のパス。 */
interface DiffGitPaths {
  readonly oldPath: Option.Option<string>;
  readonly newPath: Option.Option<string>;
}

/**
 * `diff --git a/X b/Y`のクォートなしの部分からパスを推定します。
 * パスに空白が含まれると分割位置が一意に決まらないため、
 * `---`/`+++`や`rename from/to`がある場合はそちらを優先します。
 */
function splitDiffGitPaths(rest: string): DiffGitPaths {
  // `a/X b/X`のように同じパスが並ぶ場合は、全体の長さから一意に切り出せます。
  const separatorLength = " ".length;
  const bodyLength = rest.length - "a/".length - separatorLength - "b/".length;
  if (bodyLength > 0 && bodyLength % 2 === 0) {
    const half = bodyLength / 2;
    const oldCandidate = rest.slice("a/".length, "a/".length + half);
    const newCandidate = rest.slice("a/".length + half + separatorLength + "b/".length);
    if (rest.startsWith("a/") && oldCandidate === newCandidate) {
      return { oldPath: Option.some(oldCandidate), newPath: Option.some(newCandidate) };
    }
  }
  const separator = rest.lastIndexOf(" b/");
  if (separator < 0) {
    return { oldPath: Option.none(), newPath: Option.none() };
  }
  return {
    oldPath: Option.some(stripPrefix(rest.slice(0, separator), "a/")),
    newPath: Option.some(rest.slice(separator + " b/".length)),
  };
}

/** `diff --git`行のパス部分。両方クォートされていればそのまま読み、そうでなければ推定します。 */
const diffGitPaths: P.Parser<C.Char, DiffGitPaths> = pipe(
  quotedPath,
  P.bindTo("oldPath"),
  P.apFirst(C.char(" ")),
  P.bind("newPath", () => quotedPath),
  P.apFirst(restOfLine),
  P.map(({ oldPath, newPath }) => ({
    oldPath: Option.some(stripPrefix(oldPath, "a/")),
    newPath: Option.some(stripPrefix(newPath, "b/")),
  })),
  P.alt(() => pipe(restOfLine, P.map(splitDiffGitPaths))),
);

// ファイルヘッダ行。

const fileStartLine: P.Parser<C.Char, HeaderLine> = pipe(
  withRaw(pipe(literal("diff --git "), P.apSecond(diffGitPaths))),
  P.map(({ raw, value }) => ({ kind: "fileStart", raw, ...value })),
);

const oldPathLine: P.Parser<C.Char, HeaderLine> = pipe(
  withRaw(pathLine("--- ", "a/")),
  P.map(({ raw, value }) => ({ kind: "oldPath", raw, path: value })),
);

const newPathLine: P.Parser<C.Char, HeaderLine> = pipe(
  withRaw(pathLine("+++ ", "b/")),
  P.map(({ raw, value }) => ({ kind: "newPath", raw, path: value })),
);

/** `rename from`/`rename to`。パスが読めなければただのヘッダ行として扱います。 */
function renameLine(lead: string, kind: "renameFrom" | "renameTo"): P.Parser<C.Char, HeaderLine> {
  return pipe(
    withRaw(pathLine(lead, "")),
    P.map(
      ({ raw, value }): HeaderLine =>
        Option.match(value, {
          onNone: () => ({ kind: "other", raw }),
          onSome: (path) => ({ kind, raw, path }),
        }),
    ),
  );
}

const binaryLine: P.Parser<C.Char, HeaderLine> = pipe(
  withRaw(
    pipe(
      literal("Binary files "),
      P.alt(() => literal("GIT binary patch")),
      P.apFirst(restOfLine),
    ),
  ),
  P.map(({ raw }) => ({ kind: "binary", raw })),
);

/** 意味を持たないヘッダ行(`index`, `new file mode`など)。ファイルやhunkの始まりは含みません。 */
const otherHeaderLine: P.Parser<C.Char, HeaderLine> = pipe(
  notFollowedBy(literal("diff --git ")),
  P.apSecond(notFollowedBy(hunkHeaderNumbers)),
  P.apSecond(restOfLine),
  P.map((raw) => ({ kind: "other", raw })),
);

/** `diff --git`以外のファイルヘッダ行。 */
const headerLine: P.Parser<C.Char, HeaderLine> = pipe(
  oldPathLine,
  P.alt(() => newPathLine),
  P.alt(() => renameLine("rename from ", "renameFrom")),
  P.alt(() => renameLine("rename to ", "renameTo")),
  P.alt(() => binaryLine),
  P.alt(() => otherHeaderLine),
);

// hunk本文。

/** 行番号付きdiffで各行の先頭に付いている行番号と区切りの空白。 */
const lineNumberPrefix = /^ *[0-9]+ /;

/**
 * hunk本文を読み進めている間の状態。`chainRec`のループ変数です。
 * 読み終えた行は、配列に毎回追加して複製すると行数の二乗の時間がかかるため、
 * 末尾への追加が定数時間の永続構造である`Chunk`で持ちます。
 */
interface HunkBodyState {
  readonly oldLine: number;
  readonly newLine: number;
  readonly oldRemaining: number;
  readonly newRemaining: number;
  readonly lines: Chunk.Chunk<HunkBodyLine>;
}

/**
 * 本文1行の元の文字列を、先頭のマーカーで分類した結果。行番号はまだ付いていません。
 * `noNewline`は`\ No newline at end of file`の印です。
 */
type MarkedLine =
  | { readonly kind: DiffLine["kind"]; readonly raw: string; readonly content: string }
  | { readonly kind: "noNewline"; readonly raw: string };

/**
 * 行番号の付いていない本文1行を、先頭のマーカーで分類します。
 * 一部のツールは空の文脈行の先頭の空白を落とすため、空行も文脈行として扱います。
 */
function markRawLine(raw: string): Option.Option<MarkedLine> {
  const marker = raw.slice(0, 1);
  const content = raw.slice(1);
  switch (marker) {
    case "-": {
      return Option.some({ kind: "delete", raw, content });
    }
    case "+": {
      return Option.some({ kind: "add", raw, content });
    }
    case " ":
    case "": {
      return Option.some({ kind: "context", raw, content });
    }
    default: {
      return Option.none();
    }
  }
}

/**
 * 行番号付き形式の本文1行を分類します。
 * 行番号を取り除いてから分類することを先に試し、
 * 分類できなければ行番号なしの行として分類し直します。
 * 生のdiffの` 42 foo`のような文脈行は、行番号の付いた行にも見えますが、
 * 行番号を取り除くとマーカーの判定に失敗するためです。
 * 分類し直すので、行番号付きのパッチに生のdiffの行が混ざっていてもベストエフォートで読めます。
 */
function markNumberedLine(line: string): Option.Option<MarkedLine> {
  return Option.orElse(markRawLine(line.replace(lineNumberPrefix, "")), () => markRawLine(line));
}

/**
 * 本文1行を分類します。
 * `\ No newline at end of file`の印には行番号が付かないので、形式に関わらず先に見分けます。
 */
function markLine(format: DiffFormat, line: string): Option.Option<MarkedLine> {
  if (line.startsWith("\\")) {
    return Option.some({ kind: "noNewline", raw: line });
  }
  return format === "raw" ? markRawLine(line) : markNumberedLine(line);
}

/**
 * 残り行数と矛盾しない本文行だけを受け付け、行番号を付けて状態を進めます。
 * `\ No newline at end of file`の印は行数に数えないので、残りが尽きた後でも受け付けます。
 */
function advance(state: HunkBodyState, line: MarkedLine): Option.Option<HunkBodyState> {
  if (line.kind === "noNewline") {
    return Option.some({ ...state, lines: Chunk.append(state.lines, line) });
  }
  const { raw, content } = line;
  switch (line.kind) {
    case "delete": {
      if (state.oldRemaining === 0) {
        return Option.none();
      }
      return Option.some({
        ...state,
        oldLine: state.oldLine + 1,
        oldRemaining: state.oldRemaining - 1,
        lines: Chunk.append(state.lines, { kind: "delete", raw, content, oldLine: state.oldLine }),
      });
    }
    case "add": {
      if (state.newRemaining === 0) {
        return Option.none();
      }
      return Option.some({
        ...state,
        newLine: state.newLine + 1,
        newRemaining: state.newRemaining - 1,
        lines: Chunk.append(state.lines, { kind: "add", raw, content, newLine: state.newLine }),
      });
    }
    case "context": {
      if (state.oldRemaining === 0 || state.newRemaining === 0) {
        return Option.none();
      }
      return Option.some({
        oldLine: state.oldLine + 1,
        newLine: state.newLine + 1,
        oldRemaining: state.oldRemaining - 1,
        newRemaining: state.newRemaining - 1,
        lines: Chunk.append(state.lines, {
          kind: "context",
          raw,
          content,
          oldLine: state.oldLine,
          newLine: state.newLine,
        }),
      });
    }
  }
}

/**
 * hunk本文。ヘッダの行数を残りとして数えながら読み、両方が尽きたら終わります。
 * 本文に`--- foo`のような削除行があっても、残りが尽きるまではファイルヘッダとは誤認しません。
 * 残りと矛盾する行(壊れたdiff)が来た場合はそこで本文を打ち切り、以降は通常の行として扱います。
 *
 * diffの大半は本文行なので、行を切り出してから文字列として分類し、
 * `restOfLine`と同じ理由で1文字ずつのパーサの連結を避けています。
 */
function hunkBody(
  header: HunkHeader,
  format: DiffFormat,
): P.Parser<C.Char, readonly HunkBodyLine[]> {
  type Step = E.Either<HunkBodyState, readonly HunkBodyLine[]>;
  const initial: HunkBodyState = {
    oldLine: header.oldStart,
    newLine: header.newStart,
    oldRemaining: header.oldLines,
    newRemaining: header.newLines,
    lines: Chunk.empty(),
  };
  return P.ChainRec.chainRec<C.Char, HunkBodyState, readonly HunkBodyLine[]>(initial, (state) =>
    pipe(
      restOfLine,
      filterMap(
        (line): Option.Option<Step> =>
          pipe(
            markLine(format, line),
            Option.flatMap((marked) => advance(state, marked)),
            Option.map(E.left),
          ),
      ),
      // 配列への変換は本文の長さに比例するため、毎ステップではなく終了が確定した時だけ行います。
      P.alt(() => P.succeed<C.Char, Step>(E.right(Chunk.toReadonlyArray(state.lines)))),
    ),
  );
}

/** hunkヘッダ行とその本文。 */
function hunk(format: DiffFormat): P.Parser<C.Char, DocumentHunk> {
  return pipe(
    hunkHeaderLine,
    P.chain(({ raw, value }) =>
      pipe(
        hunkBody(value, format),
        P.map((lines) => ({ ...value, header: raw, lines })),
      ),
    ),
  );
}

// ファイルと文書。

/**
 * 1ファイル分。
 * `diff --git`で始まる通常の形式のほか、
 * `---`から始まるplainなunified diffや、ヘッダ無しでhunkだけが続く断片も受け付けます。
 * どの形でも1行以上消費するため、`many`で繰り返しても止まります。
 */
function file(format: DiffFormat): P.Parser<C.Char, DocumentFile> {
  const hunks = P.many(hunk(format));
  const withStart = pipe(
    fileStartLine,
    P.bindTo("start"),
    P.bind("headers", () => P.many(headerLine)),
    P.bind("hunks", () => hunks),
    P.map(({ start, headers, hunks }) => ({ headers: [start, ...headers], hunks })),
  );
  const withoutStart = pipe(
    P.many1(headerLine),
    P.bindTo("headers"),
    P.bind("hunks", () => hunks),
  );
  const hunksOnly = pipe(
    P.many1(hunk(format)),
    P.map((hunks) => ({ headers: [], hunks })),
  );
  return pipe(
    withStart,
    P.alt<C.Char, DocumentFile>(() => withoutStart),
    P.alt<C.Char, DocumentFile>(() => hunksOnly),
  );
}

/** diff全体を文書木として解析します。 */
export function parseDiffDocument(diff: string, format: DiffFormat): DiffDocument {
  const trailingNewline = diff.endsWith("\n");
  // 全ての行を改行終端に揃えることで、行パーサが末尾の行だけ特別扱いせずに済みます。
  const normalized = diff === "" || trailingNewline ? diff : `${diff}\n`;
  const document = pipe(P.many(file(format)), P.apFirst(P.eof<C.Char>()));
  const result = document(stream(normalized.split(""), 0));
  if (!E.isRight(result)) {
    // `otherHeaderLine`が任意の行を受け付けるため、ここに来るのは文法の欠陥です。
    throw new Error(`unified diff could not be parsed at offset ${result.left.input.cursor}`);
  }
  return { files: result.right.value, trailingNewline };
}

/**
 * ヘッダ行の列から片側のパスを決めます。
 * `---`/`+++`行があればそれが正で、`/dev/null`ならそちら側にファイルは無いと分かります。
 * 無ければ`rename from/to`、さらに無ければ`diff --git`行からの推定に頼ります。
 */
function resolvePath(
  headers: readonly HeaderLine[],
  fromPathHeader: (header: HeaderLine) => Option.Option<Option.Option<string>>,
  fromRename: (header: HeaderLine) => Option.Option<string>,
  fromFileStart: (header: HeaderLine) => Option.Option<string>,
): Option.Option<string> {
  return pipe(
    Arr.findLast(headers, fromPathHeader),
    Option.orElse(() => Option.map(Arr.findLast(headers, fromRename), Option.some)),
    Option.orElse(() => Option.map(Arr.findLast(headers, fromFileStart), Option.some)),
    Option.flatten,
  );
}

/** 文書木の1ファイルを構造に変換します。パスが一つも分からないものはファイルとみなしません。 */
function toDiffFile(documentFile: DocumentFile): Option.Option<DiffFile> {
  const { headers, hunks } = documentFile;
  const content: FileContent = headers.some((header) => header.kind === "binary")
    ? { kind: "binary" }
    : {
        kind: "text",
        hunks: hunks.map(({ oldStart, oldLines, newStart, newLines, header, lines }) => ({
          oldStart,
          oldLines,
          newStart,
          newLines,
          header,
          lines: Arr.getSomes(
            lines.map((line): Option.Option<DiffLine> => {
              switch (line.kind) {
                case "noNewline": {
                  return Option.none();
                }
                case "context": {
                  const { content, oldLine, newLine } = line;
                  return Option.some({ kind: "context", content, oldLine, newLine });
                }
                case "add": {
                  const { content, newLine } = line;
                  return Option.some({ kind: "add", content, newLine });
                }
                case "delete": {
                  const { content, oldLine } = line;
                  return Option.some({ kind: "delete", content, oldLine });
                }
              }
            }),
          ),
        })),
      };
  const oldPath = resolvePath(
    headers,
    (header) => (header.kind === "oldPath" ? Option.some(header.path) : Option.none()),
    (header) => (header.kind === "renameFrom" ? Option.some(header.path) : Option.none()),
    (header) => (header.kind === "fileStart" ? header.oldPath : Option.none()),
  );
  const newPath = resolvePath(
    headers,
    (header) => (header.kind === "newPath" ? Option.some(header.path) : Option.none()),
    (header) => (header.kind === "renameTo" ? Option.some(header.path) : Option.none()),
    (header) => (header.kind === "fileStart" ? header.newPath : Option.none()),
  );
  if (Option.isSome(oldPath) && Option.isSome(newPath)) {
    return Option.some(
      oldPath.value === newPath.value
        ? { kind: "modified", path: newPath.value, content }
        : { kind: "renamed", oldPath: oldPath.value, path: newPath.value, content },
    );
  }
  if (Option.isSome(newPath)) {
    return Option.some({ kind: "added", path: newPath.value, content });
  }
  if (Option.isSome(oldPath)) {
    return Option.some({ kind: "deleted", path: oldPath.value, content });
  }
  return Option.none();
}

/** 生のunified diff(`git diff`やGitHub API)を解析します。 */
export function parseUnifiedDiff(diff: string): readonly DiffFile[] {
  return Arr.getSomes(parseDiffDocument(diff, "raw").files.map(toDiffFile));
}

/**
 * 行番号付きdiff(get-review-infoの`changeset.patch`)を解析します。
 * 行番号の付いていない行も生のdiffとして読めますが、
 * 本文が「数字と空白」で始まる行は行番号付きと区別できないため、
 * 生のdiffに対する結果は保証しません。
 */
export function parseNumberedDiff(diff: string): readonly DiffFile[] {
  return Arr.getSomes(parseDiffDocument(diff, "numbered").files.map(toDiffFile));
}
