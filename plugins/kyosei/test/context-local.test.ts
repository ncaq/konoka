import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Octokit } from "octokit";
import { describe, expect } from "vitest";
import { resolveLocalContext } from "../src/context-local";
import { FakeCommandError, fakeChildProcessSpawner } from "./fake-command";

/** APIを呼ばれない前提のOctokit。作るだけでは通信しません。 */
const dummyOctokit = new Octokit();

describe("resolveLocalContext", () => {
  // ブランチ解決の入口で必ずgitが必要なので、
  // フェイクで全コマンドを失敗させてrejectされることを確認します。
  it.effect("コマンド実行が全て失敗する場合は失敗で抜ける", () =>
    resolveLocalContext(dummyOctokit).pipe(
      Effect.flip,
      Effect.tap((err) => Effect.sync(() => expect(err).toBeInstanceOf(FakeCommandError))),
      Effect.provide(
        fakeChildProcessSpawner(() =>
          Effect.fail(new FakeCommandError({ message: "simulated git failure" })),
        ),
      ),
    ),
  );
});
