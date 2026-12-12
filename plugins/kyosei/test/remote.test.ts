import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { getRemoteName, getRemoteRepo, NoGitRemotes, type RemoteRepo } from "../src/remote";
import { FakeCommandError, fakeChildProcessSpawner, type CommandHandler } from "./fake-command";

const sequenceHandler = (responses: Effect.Effect<string, Error>[]): CommandHandler => {
  let index = 0;
  return () => {
    const next = responses[index++];
    if (next == null) {
      return Effect.die(new Error(`unexpected command call #${index}`));
    }
    return next;
  };
};

/** 接続先のGitHubのホストを決める環境変数。 */
const hostEnvironmentVariableNameList = ["GITHUB_SERVER_URL", "GITHUB_API_URL", "GH_HOST"] as const;

/**
 * 接続先のGitHubのホストを決める環境変数を、指定したもの以外は未設定にします。
 * 実行する環境の環境変数でテストの結果が変わらないようにするためです。
 */
function stubHostEnvironment(
  values: Partial<Record<(typeof hostEnvironmentVariableNameList)[number], string>>,
): void {
  for (const name of hostEnvironmentVariableNameList) {
    vi.stubEnv(name, values[name]);
  }
}

/** 解決済みのリモート名を渡して、`git remote get-url`が`url`を返す時の`getRemoteRepo`を実行します。 */
function getRemoteRepoFromUrl(url: string): Effect.Effect<RemoteRepo, Error> {
  return getRemoteRepo("origin").pipe(
    Effect.provide(fakeChildProcessSpawner(sequenceHandler([Effect.succeed(`${url}\n`)]))),
  );
}

/** `git remote get-url`が`url`を返す時に`RemoteUrlParseError`で失敗することを確かめます。 */
function expectRemoteUrlParseError(url: string): Effect.Effect<void, RemoteRepo> {
  return getRemoteRepoFromUrl(url).pipe(
    Effect.flip,
    Effect.flatMap((err) =>
      Effect.sync(() => expect(err).toMatchObject({ _tag: "RemoteUrlParseError", url })),
    ),
  );
}

/** `git remote get-url`が`url`を返す時に`test-owner/test-repo`として解析されることを確かめます。 */
function expectTestRepo(url: string): Effect.Effect<void, Error> {
  return getRemoteRepoFromUrl(url).pipe(
    Effect.flatMap((repo) =>
      Effect.sync(() =>
        expect(repo).toEqual({
          remoteName: "origin",
          owner: "test-owner",
          repo: "test-repo",
        }),
      ),
    ),
  );
}

describe("getRemoteName", () => {
  it.effect("upstreamが設定されている場合はupstreamからリモート名を取得する", () =>
    getRemoteName().pipe(
      Effect.tap((name) => Effect.sync(() => expect(name).toBe("origin"))),
      Effect.provide(fakeChildProcessSpawner(sequenceHandler([Effect.succeed("origin/master\n")]))),
    ),
  );

  it.effect("upstreamが設定されていない場合はgit remoteの先頭を使う", () =>
    getRemoteName().pipe(
      Effect.tap((name) => Effect.sync(() => expect(name).toBe("upstream"))),
      Effect.provide(
        fakeChildProcessSpawner(
          sequenceHandler([
            Effect.fail(new FakeCommandError({ message: "fatal: no upstream configured" })),
            Effect.succeed("upstream\norigin\n"),
          ]),
        ),
      ),
    ),
  );

  it.effect("リモートが1つも設定されていない場合はNoGitRemotesで失敗する", () =>
    getRemoteName().pipe(
      Effect.flip,
      Effect.tap((err) => Effect.sync(() => expect(err).toBeInstanceOf(NoGitRemotes))),
      Effect.provide(
        fakeChildProcessSpawner(
          sequenceHandler([
            Effect.fail(new FakeCommandError({ message: "fatal: no upstream configured" })),
            Effect.succeed("\n"),
          ]),
        ),
      ),
    ),
  );
});

describe("getRemoteRepo", () => {
  beforeEach(() => {
    stubHostEnvironment({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("リモートURLからowner/repoを解析する", () =>
    getRemoteRepo().pipe(
      Effect.tap((repo) =>
        Effect.sync(() =>
          expect(repo).toEqual({
            remoteName: "origin",
            owner: "test-owner",
            repo: "test-repo",
          }),
        ),
      ),
      Effect.provide(
        fakeChildProcessSpawner(
          sequenceHandler([
            Effect.succeed("origin/master\n"),
            Effect.succeed("https://github.com/test-owner/test-repo.git\n"),
          ]),
        ),
      ),
    ),
  );

  it.effect("SSH形式のURLも解析できる", () =>
    getRemoteRepo().pipe(
      Effect.tap((repo) =>
        Effect.sync(() =>
          expect(repo).toEqual({
            remoteName: "origin",
            owner: "test-owner",
            repo: "test-repo",
          }),
        ),
      ),
      Effect.provide(
        fakeChildProcessSpawner(
          sequenceHandler([
            Effect.succeed("origin/master\n"),
            Effect.succeed("git@github.com:test-owner/test-repo.git\n"),
          ]),
        ),
      ),
    ),
  );

  it.effect("解決済みのリモート名を渡した場合はリモート名の解決を省略する", () =>
    getRemoteRepo("upstream").pipe(
      Effect.tap((repo) =>
        Effect.sync(() =>
          expect(repo).toEqual({
            remoteName: "upstream",
            owner: "test-owner",
            repo: "test-repo",
          }),
        ),
      ),
      Effect.provide(
        // 1回目の呼び出しがget-urlになる=getRemoteNameのgit呼び出しが省略されている。
        fakeChildProcessSpawner(
          sequenceHandler([Effect.succeed("https://github.com/test-owner/test-repo.git\n")]),
        ),
      ),
    ),
  );

  // `gitUrlParse`はローカルのパスに対して例外を投げるので、欠陥にならないことを確かめます。
  it.effect.each(["/tmp/repo.git", "/tmp/repo", "../repo"])(
    "ローカルのパス%sはRemoteUrlParseErrorで失敗する",
    (url) => expectRemoteUrlParseError(url),
  );

  it.effect("file://のURLはRemoteUrlParseErrorで失敗する", () =>
    expectRemoteUrlParseError("file:///tmp/repo.git"),
  );

  // 平文のHTTPは、ホストが接続先と一致していても意図的に受け付けません。
  it.effect("平文のhttp://のURLはRemoteUrlParseErrorで失敗する", () =>
    expectRemoteUrlParseError("http://github.com/test-owner/test-repo.git"),
  );

  it.effect("GitHub以外のホストのURLはRemoteUrlParseErrorで失敗する", () =>
    expectRemoteUrlParseError("https://gitlab.com/test-owner/test-repo.git"),
  );

  it.effect(
    "接続先がGitHub Enterprise Serverならgithub.comのURLはRemoteUrlParseErrorで失敗する",
    () => {
      stubHostEnvironment({ GITHUB_SERVER_URL: "https://ghe.example.com" });
      return expectRemoteUrlParseError("https://github.com/test-owner/test-repo.git");
    },
  );

  it.effect("接続先のホストとは大文字小文字を区別せずに比較する", () => {
    stubHostEnvironment({ GH_HOST: "GHE.example.com" });
    return expectTestRepo("https://ghe.example.com/test-owner/test-repo.git");
  });

  it.effect("GITHUB_API_URLがapi.github.comならgithub.comのURLを解析する", () => {
    stubHostEnvironment({ GITHUB_API_URL: "https://api.github.com" });
    return expectTestRepo("https://github.com/test-owner/test-repo.git");
  });

  // GitHub Enterprise Cloud with data residencyは、APIのホストがwebのホストの先頭にapi.を付けたものです。
  it.effect("GITHUB_API_URLがapi.SUBDOMAIN.ghe.comならSUBDOMAIN.ghe.comのURLを解析する", () => {
    stubHostEnvironment({ GITHUB_API_URL: "https://api.octocorp.ghe.com" });
    return expectTestRepo("https://octocorp.ghe.com/test-owner/test-repo.git");
  });

  // `GH_HOST`はURLではなくホストなので、ポートを含むことがあります。
  it.effect("GH_HOSTがポートを含んでいても同じホストのURLを解析する", () => {
    stubHostEnvironment({ GH_HOST: "ghe.example.com:8443" });
    return expectTestRepo("https://ghe.example.com:8443/test-owner/test-repo.git");
  });

  // APIクライアントは`GITHUB_API_URL`を最優先するので、比較するホストも同じ順で決めます。
  it.effect(
    "GITHUB_SERVER_URLとGITHUB_API_URLが食い違うならGITHUB_API_URLのホストのURLを解析する",
    () => {
      stubHostEnvironment({
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_API_URL: "https://ghe.example.com/api/v3",
      });
      return expectTestRepo("https://ghe.example.com/test-owner/test-repo.git");
    },
  );

  // sshの設定で別名を付けたホストは実際の接続先が分からないので、ホストを比較しません。
  it.effect("SSH形式のURLはホストに別名が付いていても解析する", () =>
    expectTestRepo("git@github-work:test-owner/test-repo.git"),
  );

  it.effect("接続先のホストを決める環境変数がURLとして不正ならEnvVarInvalidUrlで失敗する", () => {
    stubHostEnvironment({ GITHUB_SERVER_URL: "not a url" });
    return getRemoteRepoFromUrl("https://github.com/test-owner/test-repo.git").pipe(
      Effect.flip,
      Effect.tap((err) =>
        Effect.sync(() =>
          expect(err).toMatchObject({ _tag: "EnvVarInvalidUrl", name: "GITHUB_SERVER_URL" }),
        ),
      ),
    );
  });
});
