import { NodeServices } from "@effect/platform-node";
import { describe, it } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Result } from "effect";
import { expect } from "vitest";
import { konokaEdit } from "../src/konoka-editor";

describe("konokaEdit", () => {
  it.effect("`EDITOR`が0で終わる場合は成功する", () =>
    konokaEdit("/tmp/konoka-editor-test-arg").pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ EDITOR: "true" }),
      ),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect("`EDITOR`が非0で終わる場合は終了コードを含むdefectで死ぬ", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(konokaEdit("/tmp/konoka-editor-test-arg"));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const defect = Cause.findDefect(exit.cause);
        expect(Result.isSuccess(defect)).toBe(true);
        if (Result.isSuccess(defect)) {
          // 起動したコマンド全体が表示されることを確かめます。
          const command = `sh -c 'false "$@"' konoka-editor /tmp/konoka-editor-test-arg`;
          expect(String(defect.success)).toContain(
            `EditorFailedError: Editor command "${command}" failed with exit code 1.`,
          );
        }
      }
    }).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ EDITOR: "false" }),
      ),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect("引数のファイルパスが`$1`としてエディタに渡る", () => {
    // 内側に`sh -c`をもう一段噛ませることで、`"$@"`を素直な位置引数として受け取り、
    // `$1`が`konokaEdit`に渡したファイルパスと一致するかを終了コードで判定します。
    const arg = "/tmp/konoka-editor-passthrough-test";
    const editor = `sh -c 'test "$1" = "${arg}"' --`;
    return konokaEdit(arg).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ EDITOR: editor }),
      ),
      Effect.provide(NodeServices.layer),
    );
  });
});
