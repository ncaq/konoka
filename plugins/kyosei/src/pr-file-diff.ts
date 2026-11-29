/**
 * PRの差分を、`pulls.listFiles`が返すファイルごとのpatchから組み立てるモジュール。
 *
 * 変更されたファイルが300件を超えるPRなどでは、
 * `pulls.get`でdiff形式の差分を取得できません。
 * その代わりに使います。
 *
 * `pulls.listFiles`には以下の制約があります。
 *
 * - 一覧が返すのは3000件までです。
 * - 1回のレスポンスに含められる差分の量に上限があります。
 *   上限を超えると、そのページの末尾のファイルは`patch`が省かれ、
 *   `additions`や`changes`も0になります。
 *   バイナリファイルや差分が大きすぎるファイルとは見分けられません。
 *
 * 上限で省かれたファイルを取り戻すため、
 * ページの中で最後に`patch`が付いたファイルより後ろにあるファイルだけを、
 * より小さいページで取り直します。
 * 1件ずつのページでも`patch`が付かず`changes`が1以上のファイルは、
 * 差分が大きすぎて得られなかったものとして報告します。
 * `changes`が0のファイルは内容の変更を伴わないものとして報告しません。
 * 取り直す間にPRが更新されて確かめられなかったファイルも報告します。
 */

import { Effect } from "effect";
import type { UnknownError } from "effect/Cause";
import type { Octokit } from "octokit";
import type { PrIdentifier } from "./context-type";

/** ファイルごとのpatchから組み立てた差分。 */
export interface PrFileDiff {
  /** `git diff`と同じ形式に組み立てた差分です。 */
  readonly diff: string;
  /**
   * GitHub APIが差分を返さなかったファイルのパス。
   * 差分が大きすぎるファイルか、取得している間にPRが更新されて確かめられなかったファイルです。
   */
  readonly missingPaths: readonly string[];
  /** 一覧の件数が上限に達していて、それ以降のファイルが欠けている可能性があるか。 */
  readonly mayBeTruncated: boolean;
}

/** `pulls.listFiles`が一覧を返すファイルの上限。 */
const maxListedFiles = 3000 as const;

/**
 * 取得に使うページの大きさ。
 * 最初は最大の100件で一覧を取り、上限で省かれたファイルを順に小さいページで取り直します。
 */
const initialPageSize = 100 as const;
const retryPageSizes = [10, 1] as const;

/** 取り直しのリクエストを同時に送る数。GitHubの二次的なレート制限を避けるため絞ります。 */
const retryConcurrency = 5 as const;

/** パスのクォートで1文字のエスケープを使う文字。それ以外の制御文字は8進数で書きます。 */
const pathEscapes = new Map<string, string>([
  ['"', '\\"'],
  ["\\", "\\\\"],
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\r", "\\r"],
] as const);

/** 差分の組み立てに使う、`pulls.listFiles`の1件分。 */
interface ListedFile {
  readonly filename: string;
  readonly status: string;
  readonly previousFilename?: string;
  readonly patch?: string;
  readonly changes: number;
}

/** 一覧の中の位置`offset`から始まる1ページ分。 */
interface FilePage {
  readonly offset: number;
  readonly files: readonly ListedFile[];
}

function fetchPage(
  octokit: Octokit,
  pr: PrIdentifier,
  pageSize: number,
  pageIndex: number,
): Effect.Effect<FilePage, UnknownError> {
  return Effect.tryPromise(() =>
    octokit.rest.pulls.listFiles({
      owner: pr.owner,
      repo: pr.repo,
      pull_number: pr.prNumber,
      per_page: pageSize,
      page: pageIndex + 1,
    } as const),
  ).pipe(
    Effect.map(
      (response) =>
        ({
          offset: pageIndex * pageSize,
          files: response.data.map(
            (file) =>
              ({
                filename: file.filename,
                status: file.status,
                changes: file.changes,
                ...(file.previous_filename == null
                  ? {}
                  : { previousFilename: file.previous_filename }),
                ...(file.patch == null ? {} : { patch: file.patch }),
              }) as const satisfies ListedFile,
          ),
        }) as const satisfies FilePage,
    ),
  );
}

/**
 * 最初の大きさのページで、`pageIndex`のページから一覧の最後のページまでを順に取得します。
 * 件数が足りないページが来るか、一覧の件数の上限に達したら止めます。
 */
function fetchPagesFrom(
  octokit: Octokit,
  pr: PrIdentifier,
  pageIndex: number,
): Effect.Effect<readonly FilePage[], UnknownError> {
  return fetchPage(octokit, pr, initialPageSize, pageIndex).pipe(
    Effect.flatMap((page) =>
      page.files.length < initialPageSize || (pageIndex + 1) * initialPageSize >= maxListedFiles
        ? Effect.succeed([page] as const)
        : fetchPagesFrom(octokit, pr, pageIndex + 1).pipe(
            Effect.map((rest) => [page, ...rest] as const),
          ),
    ),
  );
}

/**
 * ページの中で、差分の量の上限によって`patch`が省かれた可能性のあるファイルの、一覧の中の位置。
 * 上限で省かれるのはページの末尾なので、最後に`patch`が付いたファイルより後ろだけが該当します。
 * `patch`が1件も無いページは上限に達していないので、該当するファイルはありません。
 */
function trimmedTail(page: FilePage): readonly number[] {
  const lastWithPatch = page.files.findLastIndex((file) => file.patch != null);
  if (lastWithPatch < 0) {
    return [] as const;
  }
  return page.files.map((_, index) => page.offset + index).slice(lastWithPatch + 1);
}

/** 取り直しを進めている途中の状態。 */
interface RetryState {
  readonly files: readonly ListedFile[];
  /** まだ`patch`を取り直す必要があるファイルの、一覧の中の位置。 */
  readonly candidates: ReadonlySet<number>;
  /**
   * 取り直す間に一覧がずれて、上限で省かれたのかを確かめられなかったファイルの、一覧の中の位置。
   * `changes`も0に省かれているかもしれないので、内容の変更を伴わないファイルとは扱いません。
   */
  readonly unconfirmed: ReadonlySet<number>;
}

/**
 * `candidates`のファイルを含むページを`pageSize`の大きさで取り直し、取り直した結果に差し替えます。
 * 取り直す間にPRが更新されて一覧がずれていることがあるので、ファイル名が一致するものだけを使います。
 */
function retryCandidates(
  octokit: Octokit,
  pr: PrIdentifier,
  state: RetryState,
  pageSize: number,
): Effect.Effect<RetryState, UnknownError> {
  return Effect.gen(function* () {
    const pageIndexes = new Set(state.candidates.values().map((i) => Math.floor(i / pageSize)));
    const pages = yield* Effect.forEach(
      pageIndexes,
      (pageIndex) => fetchPage(octokit, pr, pageSize, pageIndex),
      { concurrency: retryConcurrency } as const,
    );
    const retried = pages
      .flatMap((page) => page.files.map((file, i) => ({ index: page.offset + i, file }) as const))
      .filter(
        ({ index, file }) =>
          state.candidates.has(index) && state.files[index]?.filename === file.filename,
      );
    // `patch`が付かなかったものも差し替えます。
    // 最初の一覧では上限で`changes`も0に省かれているので、取り直した値の方が正しいためです。
    // 候補に残ったものは、次の小さいページで再び差し替わります。
    const replacements = new Map(retried.map(({ index, file }) => [index, file] as const));
    const retriedIndexes = new Set(retried.map(({ index }) => index));
    const tails = new Set(pages.flatMap(trimmedTail));
    return {
      files: state.files.map((file, index) => replacements.get(index) ?? file),
      candidates: new Set(
        retried
          .filter(({ index, file }) => file.patch == null && tails.has(index))
          .map(({ index }) => index),
      ),
      unconfirmed: state.unconfirmed.union(
        new Set(state.candidates.values().filter((index) => !retriedIndexes.has(index))),
      ),
    } as const satisfies RetryState;
  });
}

function isControlCharacter(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}

/** gitと同じく、`"`や`\`や制御文字を含むパスだけをクォートします。 */
function quotePath(path: string): string {
  const chars = [...path] as const;
  if (!chars.some((char) => pathEscapes.has(char) || isControlCharacter(char))) {
    return path;
  }
  const escaped = chars
    .map(
      (char) =>
        pathEscapes.get(char) ??
        (isControlCharacter(char) ? `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}` : char),
    )
    .join("");
  return `"${escaped}"`;
}

/** 1ファイル分を`git diff`と同じ形式のヘッダとhunkにします。 */
function renderFile(file: ListedFile): string {
  const oldPath = file.previousFilename ?? file.filename;
  const newPath = file.filename;
  const verb = file.status === "copied" ? "copy" : "rename";
  const patch = file.patch ?? "";
  return (
    [
      `diff --git ${quotePath(`a/${oldPath}`)} ${quotePath(`b/${newPath}`)}`,
      ...(oldPath === newPath
        ? ([] as const)
        : ([`${verb} from ${quotePath(oldPath)}`, `${verb} to ${quotePath(newPath)}`] as const)),
      // hunkが無いファイルでもパスと追加・削除の別が分かるように、`---`と`+++`は常に書きます。
      file.status === "added" ? "--- /dev/null" : `--- ${quotePath(`a/${oldPath}`)}`,
      file.status === "removed" ? "+++ /dev/null" : `+++ ${quotePath(`b/${newPath}`)}`,
      // 末尾の改行を残すと、空の文脈行として読まれてhunkの行数と合わなくなります。
      ...(patch === ""
        ? ([] as const)
        : ([patch.endsWith("\n") ? patch.slice(0, -1) : patch] as const)),
    ] as const
  ).join("\n");
}

/**
 * 差分が欠けたファイルか。
 * 1件ずつ取り直しても`patch`が無く`changes`が0のファイルは、
 * バイナリ、空のファイル、パーミッションだけの変更、内容の変わらない名前の変更やコピーのような、
 * 内容の変更を伴わないファイルです。
 * diff形式でもhunkの無いヘッダになるだけなので、欠けたことにはしません。
 */
function isMissing(file: ListedFile, unconfirmed: boolean): boolean {
  return file.patch == null && (file.changes > 0 || unconfirmed);
}

/**
 * PRの差分を`pulls.listFiles`のファイルごとのpatchから組み立てます。
 * 差分を得られなかったファイルは、ヘッダだけを書いて`missingPaths`に入れます。
 */
export function getPrFileDiff(
  octokit: Octokit,
  pr: PrIdentifier,
): Effect.Effect<PrFileDiff, UnknownError> {
  return Effect.gen(function* () {
    const pages = yield* fetchPagesFrom(octokit, pr, 0);
    const { files, candidates, unconfirmed } = yield* Effect.reduce(
      retryPageSizes,
      (): RetryState => ({
        files: pages.flatMap((page) => page.files),
        candidates: new Set(pages.flatMap(trimmedTail)),
        unconfirmed: new Set(),
      }),
      (state, pageSize) =>
        state.candidates.size === 0
          ? Effect.succeed(state)
          : retryCandidates(octokit, pr, state, pageSize),
    );
    // 1件ずつ取り直した後は候補は残らないはずですが、残っていれば確かめられなかったものとして扱います。
    const unverified = unconfirmed.union(candidates);
    return {
      diff: files.length === 0 ? "" : `${files.map(renderFile).join("\n")}\n`,
      missingPaths: files
        .filter((file, index) => isMissing(file, unverified.has(index)))
        .map((file) => file.filename),
      mayBeTruncated: files.length >= maxListedFiles,
    } as const satisfies PrFileDiff;
  });
}
