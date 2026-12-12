import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Octokit } from "octokit";
import { describe, expect } from "vitest";
import { resolveLocalContext } from "../src/context-local";
import { FakeCommandError, fakeChildProcessSpawner, type CommandHandler } from "./fake-command";

/** APIを呼ばれない前提のOctokit。呼ばれたらネットワークに出ずに即座に失敗します。 */
const dummyOctokit = new Octokit({
  request: { fetch: () => Promise.reject(new Error("unexpected API call")) },
  retry: { enabled: false },
});

/** コマンドと引数の連結文字列をキーにstdoutを返すハンドラを作ります。 */
function gitHandler(outputs: Record<string, string>): CommandHandler {
  return (command, args) => {
    const key = [command, ...args].join(" ");
    const output = outputs[key];
    if (output == null) {
      return Effect.fail(new FakeCommandError({ message: `unexpected command: ${key}` }));
    }
    return Effect.succeed(output);
  };
}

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

  // ローカルのbareリポジトリなどをリモートにしている場合は、
  // GitHub APIを呼ばずにgitのsymbolic-refからベースブランチを求めます。
  it.effect.each(["/tmp/repo.git", "file:///tmp/repo.git"])(
    "リモートが%sならgitからデフォルトブランチを取得する",
    (url) =>
      resolveLocalContext(dummyOctokit).pipe(
        Effect.tap((context) =>
          Effect.sync(() =>
            expect(context).toEqual({
              output: "local",
              baseBranch: "master",
              remoteName: "origin",
            }),
          ),
        ),
        Effect.provide(
          fakeChildProcessSpawner(
            gitHandler({
              "git rev-parse --abbrev-ref --symbolic-full-name @{upstream}": "origin/feature\n",
              "git rev-parse --abbrev-ref HEAD": "feature\n",
              "git remote get-url origin": `${url}\n`,
              "git symbolic-ref refs/remotes/origin/HEAD": "refs/remotes/origin/master\n",
            }),
          ),
        ),
      ),
  );
});
