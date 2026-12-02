import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createOctokitClient, tokenEnvironmentVariableNameList } from "../src/client";

/**
 * テスト中に環境変数を差し替えるヘルパー。
 * 元の値を保存し、返却されたクリーンアップ関数を呼ぶことで復元します。
 */
function withEnv(overrides: Record<string, string | undefined>): () => void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    const value = overrides[key];
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value == null) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

/** 子プロセスを起動しようとしたら失敗させる`Layer`。環境変数のトークンを使う場合に`gh`を起動しないことを確かめます。 */
const forbidChildProcess = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() =>
    Effect.die(new Error("gh should not be invoked when token env is set")),
  ),
);

interface CapturedRequest {
  readonly url: string;
  readonly authorization: string | null;
}

/**
 * fetchをモックして、リクエストされたURLと認証ヘッダを記録するヘルパー。
 * 返された配列を検証に使います。
 */
function mockFetchAndCaptureRequests(): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  const mockFetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
    requests.push({
      url: url.toString(),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return Promise.resolve(
      new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  vi.stubGlobal("fetch", mockFetch);
  return requests;
}

describe("createOctokitClient", () => {
  // 手元やCIで設定されている典型的な環境変数をテスト前にクリアして、
  // テスト後に復元します。
  const envKeysToClean = [
    ...tokenEnvironmentVariableNameList,
    "GH_HOST",
    "GITHUB_API_URL",
    "GITHUB_SERVER_URL",
  ];

  beforeEach(() => {
    const overrides: Record<string, undefined> = {};
    for (const key of envKeysToClean) {
      overrides[key] = undefined;
    }
    const restoreEnv = withEnv(overrides);
    return () => {
      restoreEnv();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    };
  });

  // getGitHubBaseUrlはexportされていないため、
  // createOctokitClient経由でfetchのリクエスト先URLを検証することで間接的にテストしています。
  describe("getGitHubBaseUrlの解決", () => {
    test.each([
      {
        label: "GITHUB_API_URLが直接指定",
        env: { GITHUB_API_URL: "https://api.github.com" },
        expectedOrigin: "https://api.github.com",
      },
      {
        label: "GITHUB_SERVER_URLがgithub.com",
        env: { GITHUB_SERVER_URL: "https://github.com" },
        expectedOrigin: "https://api.github.com",
      },
      {
        label: "GITHUB_SERVER_URLがGHE",
        env: { GITHUB_SERVER_URL: "https://ghe.example.com" },
        expectedOrigin: "https://ghe.example.com",
        expectedPathPrefix: "/api/v3",
      },
      {
        label: "GH_HOSTがgithub.com",
        env: { GH_HOST: "github.com" },
        expectedOrigin: "https://api.github.com",
      },
      {
        label: "GH_HOSTがGHE",
        env: { GH_HOST: "ghe.example.com" },
        expectedOrigin: "https://ghe.example.com",
        expectedPathPrefix: "/api/v3",
      },
      {
        label: "何も設定なし(デフォルト)",
        env: {},
        expectedOrigin: "https://api.github.com",
      },
    ])(
      "「$label」の場合、`$expectedOrigin`にダブルスラッシュの無いURLでリクエストが送られる",
      async ({ env, expectedOrigin, expectedPathPrefix }) => {
        const restore = withEnv({ GITHUB_TOKEN: "ghp_test_token", ...env });
        try {
          const requests = mockFetchAndCaptureRequests();
          const octokit = await Effect.runPromise(
            createOctokitClient().pipe(Effect.provide(forbidChildProcess)),
          );
          await octokit.rest.users.getAuthenticated();

          expect(requests.length).toBeGreaterThan(0);
          for (const request of requests) {
            const url = new URL(request.url);
            expect(url.origin).toBe(expectedOrigin);
            if (expectedPathPrefix != null) {
              expect(url.pathname).toSatisfy((p: string) => p.startsWith(expectedPathPrefix));
            }
            // URL.toString()は末尾スラッシュを付けるため、
            // そのままOctokitに渡すとダブルスラッシュのURLが生成されて404になります。
            expect(request.url.replace(/^https?:\/\//, "")).not.toContain("//");
          }
        } finally {
          restore();
        }
      },
    );
  });

  describe("トークンの取得元", () => {
    test("環境変数のトークンを使う", async () => {
      const restore = withEnv({ GH_TOKEN: "ghp_from_env" });
      try {
        const requests = mockFetchAndCaptureRequests();
        const octokit = await Effect.runPromise(
          createOctokitClient().pipe(Effect.provide(forbidChildProcess)),
        );
        await octokit.rest.users.getAuthenticated();

        expect(requests.map((request) => request.authorization)).toEqual(["token ghp_from_env"]);
      } finally {
        restore();
      }
    });

    /**
     * 渡された引数をファイルに書き出してから固定のトークンを出力する、
     * 偽の`gh`を置いたディレクトリを作り、そのディレクトリと引数の記録先を返します。
     */
    async function makeFakeGh(): Promise<{ readonly binDir: string; readonly argsFile: string }> {
      const binDir = await mkdtemp(path.join(tmpdir(), "konoka-pr-fake-gh-"));
      const argsFile = path.join(binDir, "args");
      const script = path.join(binDir, "gh");
      await writeFile(
        script,
        ["#!/bin/sh", `printf '%s\\n' "$@" > '${argsFile}'`, "echo '  gho_from_gh  '", ""].join(
          "\n",
        ),
      );
      await chmod(script, 0o755);
      return { binDir, argsFile };
    }

    test.each([
      { label: "github.com", env: {}, expectedArgs: ["auth", "token"] },
      {
        label: "GHE",
        env: { GH_HOST: "ghe.example.com" },
        expectedArgs: ["auth", "token", "--hostname", "ghe.example.com"],
      },
    ])(
      "環境変数にトークンが無ければ`gh auth token`のトークンを使う($label)",
      async ({ env, expectedArgs }) => {
        const { binDir, argsFile } = await makeFakeGh();
        const restore = withEnv({ ...env, PATH: `${binDir}:${process.env["PATH"] ?? ""}` });
        try {
          const requests = mockFetchAndCaptureRequests();
          const octokit = await Effect.runPromise(
            createOctokitClient().pipe(Effect.provide(NodeServices.layer)),
          );
          await octokit.rest.users.getAuthenticated();

          expect((await readFile(argsFile, "utf8")).trimEnd().split("\n")).toEqual(expectedArgs);
          expect(requests.map((request) => request.authorization)).toEqual(["token gho_from_gh"]);
        } finally {
          restore();
          await rm(binDir, { recursive: true, force: true });
        }
      },
    );
  });
});
