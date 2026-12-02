/**
 * prettierの代わりに呼ばれるスタブを用意するテスト用のモジュール。
 * 本物のprettierの有無や版にテストの結果が左右されないようにします。
 */

import process from "node:process";
import { Effect, FileSystem, Path, type Scope } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { afterEach } from "vitest";

/**
 * スコープに紐づく一時ディレクトリに、指定した内容のスタブの`prettier`を実行可能な状態で書き出して、
 * そのディレクトリのパスを返します。
 */
export function makeStubPrettierDirectory(
  script: string,
): Effect.Effect<string, PlatformError, FileSystem.FileSystem | Path.Path | Scope.Scope> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const stubPath = path.join(directory, "prettier");
    yield* fs.writeFileString(stubPath, script);
    yield* fs.chmod(stubPath, 0o755);
    return directory;
  });
}

/**
 * `PATH`を書き換えるテストのために、テストごとに元の`PATH`へ戻すフックを登録します。
 * `describe`の中で呼んでください。
 */
export function restorePathAfterEach(): void {
  const originalPath = process.env["PATH"];
  afterEach(() => {
    if (originalPath == null) {
      delete process.env["PATH"];
    } else {
      process.env["PATH"] = originalPath;
    }
  });
}
