import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import type { PrIdentifier } from "../src/context-type";
import { getPrFileDiff } from "../src/pr-file-diff";
import { parseUnifiedDiff } from "../src/unified-diff";

const pr = { owner: "test-owner", repo: "test-repo", prNumber: 42 } as const satisfies PrIdentifier;

/** `pulls.listFiles`の1件分のうち、差分の組み立てに使うフィールドです。 */
interface FakeFile {
  readonly filename: string;
  readonly status: string;
  readonly previous_filename?: string;
  readonly patch?: string;
  readonly changes: number;
}

interface ListFilesParams {
  readonly per_page: number;
  readonly page: number;
}

/** `files`の中で`index`より前にあるファイルのpatchの長さの合計です。 */
function patchLengthBefore(files: readonly FakeFile[], index: number): number {
  return files.slice(0, index).reduce((sum, file) => sum + (file.patch?.length ?? 0), 0);
}

/**
 * `pulls.listFiles`を模したOctokitを作ります。
 * GitHubと同じく、1回のレスポンスでpatchの長さの合計が`budget`に達すると、
 * それより後ろのファイルは`patch`を省いて`changes`を0にします。
 */
function fakeOctokit(
  files: readonly FakeFile[],
  budget = Number.POSITIVE_INFINITY,
): { readonly octokit: Octokit; readonly calls: () => readonly ListFilesParams[] } {
  const listFiles = vi.fn(({ per_page, page }: ListFilesParams) => {
    const pageFiles = files.slice((page - 1) * per_page, page * per_page);
    const data = pageFiles.map((file, index) => {
      if (patchLengthBefore(pageFiles, index) < budget) {
        return file;
      }
      const { patch: _, ...rest } = file;
      return { ...rest, changes: 0 } as const;
    });
    return Promise.resolve({ data } as const);
  });
  return {
    octokit: { rest: { pulls: { listFiles } } } as const as unknown as Octokit,
    calls: () => listFiles.mock.calls.map(([{ per_page, page }]) => ({ per_page, page }) as const),
  } as const;
}

/** `count`行を追加するだけのpatchです。 */
function addedLinesPatch(count: number): string {
  return (
    [
      `@@ -0,0 +1,${count} @@`,
      ...Array.from({ length: count } as const, (_, i) => `+line ${i}`),
    ] as const
  ).join("\n");
}

describe("getPrFileDiff", () => {
  it.effect("ファイルの状態ごとにgitと同じ形式のヘッダを付けて組み立てる", () =>
    Effect.gen(function* () {
      const { octokit, calls } = fakeOctokit([
        { filename: "src/new.ts", status: "added", patch: "@@ -0,0 +1 @@\n+new", changes: 1 },
        { filename: "src/old.ts", status: "removed", patch: "@@ -1 +0,0 @@\n-old", changes: 1 },
        {
          filename: "src/foo.ts",
          status: "modified",
          // 末尾に改行があっても空の文脈行として読まれないようにします。
          patch: "@@ -1 +1 @@\n-a\n+b\n",
          changes: 2,
        },
        {
          filename: "src/renamed.ts",
          status: "renamed",
          previous_filename: "src/before.ts",
          patch: "@@ -1 +1 @@\n-x\n+y",
          changes: 2,
        },
        {
          filename: "docs/moved.md",
          status: "renamed",
          previous_filename: "docs/original.md",
          changes: 0,
        },
      ] as const);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.diff).toBe(
        (
          [
            "diff --git a/src/new.ts b/src/new.ts",
            "--- /dev/null",
            "+++ b/src/new.ts",
            "@@ -0,0 +1 @@",
            "+new",
            "diff --git a/src/old.ts b/src/old.ts",
            "--- a/src/old.ts",
            "+++ /dev/null",
            "@@ -1 +0,0 @@",
            "-old",
            "diff --git a/src/foo.ts b/src/foo.ts",
            "--- a/src/foo.ts",
            "+++ b/src/foo.ts",
            "@@ -1 +1 @@",
            "-a",
            "+b",
            "diff --git a/src/before.ts b/src/renamed.ts",
            "rename from src/before.ts",
            "rename to src/renamed.ts",
            "--- a/src/before.ts",
            "+++ b/src/renamed.ts",
            "@@ -1 +1 @@",
            "-x",
            "+y",
            "diff --git a/docs/original.md b/docs/moved.md",
            "rename from docs/original.md",
            "rename to docs/moved.md",
            "--- a/docs/original.md",
            "+++ b/docs/moved.md",
            "",
          ] as const
        ).join("\n"),
      );
      expect(
        parseUnifiedDiff(fileDiff.diff).map(
          (file) => ({ kind: file.kind, path: file.path }) as const,
        ),
      ).toEqual([
        { kind: "added", path: "src/new.ts" },
        { kind: "deleted", path: "src/old.ts" },
        { kind: "modified", path: "src/foo.ts" },
        { kind: "renamed", path: "src/renamed.ts" },
        { kind: "renamed", path: "docs/moved.md" },
      ] as const);
      // 内容の変更を伴わない名前の変更は差分が無くても欠けたことになりません。
      expect(fileDiff.missingPaths).toEqual([] as const);
      expect(fileDiff.mayBeTruncated).toBe(false);
      // ページの末尾にあるpatchの無いファイルは、上限で省かれたものと見分けられないので取り直します。
      expect(calls()).toEqual([
        { per_page: 100, page: 1 },
        { per_page: 10, page: 1 },
        { per_page: 1, page: 5 },
      ] as const);
    }),
  );

  it.effect("変更されたファイルが無ければ空の差分を返す", () =>
    Effect.gen(function* () {
      const { octokit } = fakeOctokit([] as const);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff).toEqual({ diff: "", missingPaths: [], mayBeTruncated: false } as const);
    }),
  );

  it.effect("差分の量の上限で省かれたpatchを小さいページで取り直す", () =>
    Effect.gen(function* () {
      const patch = addedLinesPatch(3);
      const files = Array.from(
        { length: 250 } as const,
        (_, i) =>
          ({
            filename: `generated/file-${String(i).padStart(3, "0")}.txt`,
            status: "added",
            patch,
            changes: 3,
          }) as const satisfies FakeFile,
      );
      // 100件のページでは先頭の約半分、10件のページなら全てにpatchが付く上限です。
      const { octokit, calls } = fakeOctokit(files, patch.length * 50);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.missingPaths).toEqual([] as const);
      expect(parseUnifiedDiff(fileDiff.diff)).toHaveLength(files.length);
      expect(
        parseUnifiedDiff(fileDiff.diff).every(
          (file) => file.content.kind === "text" && file.content.hunks.length === 1,
        ),
      ).toBe(true);
      const perPages = calls().map((call) => call.per_page);
      expect(perPages.filter((perPage) => perPage === 100)).toHaveLength(3);
      // 省かれたのは各ページの後ろ半分なので、10件のページで取り直せば足ります。
      expect(perPages.filter((perPage) => perPage === 10)).toHaveLength(5 + 5 + 0);
      expect(perPages).not.toContain(1);
    }),
  );

  it.effect("1件ずつでも変更された行の差分が無いファイルを欠けたものとして報告する", () =>
    Effect.gen(function* () {
      const { octokit, calls } = fakeOctokit([
        { filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b", changes: 2 },
        { filename: "image.png", status: "modified", changes: 0 },
        { filename: "b.ts", status: "modified", patch: "@@ -1 +1 @@\n-c\n+d", changes: 2 },
        { filename: "huge.json", status: "modified", changes: 100000 },
      ] as const);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      // 変更された行がある`huge.json`だけが、差分が大きすぎて欠けたファイルです。
      expect(fileDiff.missingPaths).toEqual(["huge.json"] as const);
      // 差分が無くてもヘッダは残すので、ファイルが変更されたことは差分から分かります。
      expect(parseUnifiedDiff(fileDiff.diff).map((file) => file.path)).toEqual([
        "a.ts",
        "image.png",
        "b.ts",
        "huge.json",
      ] as const);
      // 後ろにpatchの付いたファイルがある`image.png`は上限で省かれたのではないので取り直しません。
      expect(calls()).toEqual([
        { per_page: 100, page: 1 },
        { per_page: 10, page: 1 },
        { per_page: 1, page: 4 },
      ] as const);
    }),
  );

  it.effect("取り直しで分かった本当のchangesを使って欠けたファイルを報告する", () =>
    Effect.gen(function* () {
      const patch = addedLinesPatch(3);
      const patched = (filename: string): FakeFile =>
        ({ filename, status: "added", patch, changes: 3 }) as const satisfies FakeFile;
      // 100件のページでは先頭の10件で上限に達し、`huge.json`より後ろは`changes`も0に省かれます。
      // 10件のページで取り直すと`huge.json`の後ろに`patch`付きのファイルが来るので、
      // `huge.json`はそれ以上取り直されません。
      const { octokit } = fakeOctokit(
        [
          ...Array.from({ length: 10 } as const, (_, i) => patched(`file-${i}.txt`)),
          { filename: "huge.json", status: "modified", changes: 100000 },
          patched("file-11.txt"),
        ] as const,
        patch.length * 10,
      );

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.missingPaths).toEqual(["huge.json"] as const);
    }),
  );

  it.effect("patchが1件も無いページは取り直さない", () =>
    Effect.gen(function* () {
      const { octokit, calls } = fakeOctokit([
        { filename: "a.png", status: "added", changes: 0 },
        { filename: "b.png", status: "added", changes: 0 },
      ] as const);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.missingPaths).toEqual([] as const);
      expect(calls()).toEqual([{ per_page: 100, page: 1 }] as const);
    }),
  );

  it.effect("内容の変更を伴わないファイルは差分が無くても欠けたものとして報告しない", () =>
    Effect.gen(function* () {
      const { octokit } = fakeOctokit([
        { filename: "image.png", status: "added", changes: 0 },
        { filename: "empty.txt", status: "added", changes: 0 },
        { filename: "script.sh", status: "changed", changes: 0 },
        {
          filename: "src/copy.ts",
          status: "copied",
          previous_filename: "src/original.ts",
          changes: 0,
        },
        { filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b", changes: 2 },
      ] as const);

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      // diff形式で取れた場合もhunkの無いヘッダになるだけなので、欠けたものとはしません。
      expect(fileDiff.missingPaths).toEqual([] as const);
      expect(fileDiff.diff).toContain(
        (
          [
            "diff --git a/src/original.ts b/src/copy.ts",
            "copy from src/original.ts",
            "copy to src/copy.ts",
            "--- a/src/original.ts",
            "+++ b/src/copy.ts",
          ] as const
        ).join("\n"),
      );
    }),
  );

  it.effect(
    "取り直す間に一覧がずれた場合は取り直した結果を使わず確かめられなかったと報告する",
    () =>
      Effect.gen(function* () {
        // `b.ts`は上限で`patch`が省かれ、`changes`も0になっています。
        const original = [
          { filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b", changes: 2 },
          { filename: "b.ts", status: "modified", changes: 0 },
        ] as const satisfies readonly FakeFile[];
        // 取り直す時には先頭に別のファイルが増えていて、位置がずれています。
        const shifted = [
          { filename: "0.ts", status: "added", patch: "@@ -0,0 +1 @@\n+0", changes: 1 },
          ...original.map((file) => ({ ...file, patch: "@@ -1 +1 @@\n-x\n+y" }) as const),
        ] as const satisfies readonly FakeFile[];
        const listFiles = vi.fn(({ per_page, page }: ListFilesParams) =>
          Promise.resolve({
            data: (per_page === 100 ? original : shifted).slice(
              (page - 1) * per_page,
              page * per_page,
            ),
          } as const),
        );
        const octokit = { rest: { pulls: { listFiles } } } as const as unknown as Octokit;

        const fileDiff = yield* getPrFileDiff(octokit, pr);

        expect(fileDiff.missingPaths).toEqual(["b.ts"] as const);
        expect(fileDiff.diff).not.toContain("0.ts");
      }),
  );

  it.effect("一覧の件数の上限に達した場合はそれ以降が欠けている可能性を報告する", () =>
    Effect.gen(function* () {
      const files = Array.from(
        { length: 3100 } as const,
        (_, i) =>
          ({
            filename: `file-${i}.txt`,
            status: "added",
            patch: addedLinesPatch(1),
            changes: 1,
          }) as const satisfies FakeFile,
      );
      // GitHubは3000件より後ろを返しません。
      const { octokit, calls } = fakeOctokit(files.slice(0, 3000));

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.mayBeTruncated).toBe(true);
      expect(fileDiff.missingPaths).toEqual([] as const);
      expect(parseUnifiedDiff(fileDiff.diff)).toHaveLength(3000);
      // 3000件ちょうどでも、上限の先にある空のページは取りに行きません。
      expect(calls()).toHaveLength(30);
    }),
  );

  it.effect("特殊な文字を含むパスはgitと同じくクォートする", () =>
    Effect.gen(function* () {
      const paths = [
        "dir/tab\tname.ts",
        'quote"name.ts',
        "back\\slash.ts",
        "日本語 名前.md",
      ] as const;
      const { octokit } = fakeOctokit(
        paths.map(
          (filename) =>
            ({
              filename,
              status: "modified",
              patch: "@@ -1 +1 @@\n-a\n+b",
              changes: 2,
            }) as const satisfies FakeFile,
        ),
      );

      const fileDiff = yield* getPrFileDiff(octokit, pr);

      expect(fileDiff.diff).toContain('diff --git "a/dir/tab\\tname.ts" "b/dir/tab\\tname.ts"');
      expect(fileDiff.diff).toContain('--- "a/quote\\"name.ts"');
      expect(fileDiff.diff).toContain('+++ "b/back\\\\slash.ts"');
      // 非ASCIIの文字や空白はgitの`core.quotePath=false`と同じくクォートしません。
      expect(fileDiff.diff).toContain("+++ b/日本語 名前.md");
      expect(parseUnifiedDiff(fileDiff.diff).map((file) => file.path)).toEqual(paths);
    }),
  );

  it.effect("一覧の取得に失敗した場合は失敗する", () =>
    Effect.gen(function* () {
      const octokit = {
        rest: { pulls: { listFiles: vi.fn().mockRejectedValue(new Error("Server Error")) } },
      } as const as unknown as Octokit;

      const error = yield* getPrFileDiff(octokit, pr).pipe(Effect.flip);

      expect(error._tag).toBe("UnknownError");
      expect(error.cause).toEqual(new Error("Server Error"));
    }),
  );
});
