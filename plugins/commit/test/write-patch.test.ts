import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { EmptyCommitError, hasStagedChanges, listUnstagedChanges } from "../src/write-patch";

describe("EmptyCommitError", () => {
  test("Errorを継承している", () => {
    const error = new EmptyCommitError({ message: "test message" });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(EmptyCommitError);
  });

  test("メッセージを保持する", () => {
    const error = new EmptyCommitError({ message: "No changes to commit." });
    expect(error.message).toBe("No changes to commit.");
  });

  test("Effect.catchTagで捕捉できる", () => {
    const program = Effect.fail(new EmptyCommitError({ message: "caught" })).pipe(
      Effect.catchTag("EmptyCommitError", (err) => Effect.succeed(err.message)),
    );
    expect(Effect.runSync(program)).toBe("caught");
  });
});

describe("hasStagedChanges", () => {
  test("ステージ済みの新規ファイルを検出する", () => {
    expect(hasStagedChanges("A  new-file.ts")).toBe(true);
  });

  test("ステージ済みの変更ファイルを検出する", () => {
    expect(hasStagedChanges("M  modified-file.ts")).toBe(true);
  });

  test("ステージ済みの削除ファイルを検出する", () => {
    expect(hasStagedChanges("D  deleted-file.ts")).toBe(true);
  });

  test("ステージ済みのリネームファイルを検出する", () => {
    expect(hasStagedChanges("R  old-name.ts -> new-name.ts")).toBe(true);
  });

  test("ステージ済みのコピーファイルを検出する", () => {
    expect(hasStagedChanges("C  src.ts -> dest.ts")).toBe(true);
  });

  test("未追跡ファイルのみの場合はfalse", () => {
    expect(hasStagedChanges("?? untracked-file.ts")).toBe(false);
  });

  test("ワークツリーの変更のみの場合はfalse", () => {
    expect(hasStagedChanges(" M unstaged-file.ts")).toBe(false);
  });

  test("ステージ済みと未ステージの混在を検出する", () => {
    const status = " M unstaged.ts\nM  staged.ts\n?? untracked.ts";
    expect(hasStagedChanges(status)).toBe(true);
  });

  test("空文字列の場合はfalse", () => {
    expect(hasStagedChanges("")).toBe(false);
  });

  test("末尾に空行がある場合でも正しく検出する", () => {
    expect(hasStagedChanges("M  file.ts\n")).toBe(true);
  });
});

describe("listUnstagedChanges", () => {
  test("ワークツリーの変更を抜き出す", () => {
    expect(listUnstagedChanges(" M unstaged.ts")).toEqual([" M unstaged.ts"]);
  });

  test("ワークツリーでの削除を抜き出す", () => {
    expect(listUnstagedChanges(" D deleted.ts")).toEqual([" D deleted.ts"]);
  });

  test("未追跡ファイルを抜き出す", () => {
    expect(listUnstagedChanges("?? untracked.ts")).toEqual(["?? untracked.ts"]);
  });

  test("ステージした後に更に変更したファイルを抜き出す", () => {
    expect(listUnstagedChanges("MM both.ts")).toEqual(["MM both.ts"]);
  });

  test("ステージ済みの変更だけの行は抜き出さない", () => {
    expect(
      listUnstagedChanges("M  staged.ts\nA  added.ts\nD  deleted.ts\nR  old.ts -> new.ts"),
    ).toEqual([]);
  });

  test("ステージ済みの削除と未ステージの変更の混在から未ステージの変更だけを抜き出す", () => {
    const status = "D  removed.nix\n M default.nix\n?? new.nix";
    expect(listUnstagedChanges(status)).toEqual([" M default.nix", "?? new.nix"]);
  });

  test("空文字列の場合は空の配列", () => {
    expect(listUnstagedChanges("")).toEqual([]);
  });

  test("末尾に空行がある場合でも空行を含めない", () => {
    expect(listUnstagedChanges(" M file.ts\n")).toEqual([" M file.ts"]);
  });
});
