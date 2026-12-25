import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createOctokitClient, tokenEnvironmentVariableNameList } from "../src/client";
import { createPullRequest, pullRequestApiFromOctokit } from "../src/create-pull-request";

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/**
 * fetchをモックして、リクエストを記録するヘルパー。
 * PRの作成にもissueの更新にも通じる応答を返します。
 */
function mockFetchAndCaptureRequests(): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string | URL, init?: RequestInit) => {
      requests.push({
        method: init?.method ?? "GET",
        url: url.toString(),
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({ number: 42, html_url: "https://github.com/ncaq/konoka/pull/42" }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );
  return requests;
}

describe("createOctokitClient", () => {
  // 実行する環境のトークンやホストの指定で結果が変わらないように、関係する環境変数を空にします。
  // 空の値は未設定と同じ扱いになります。
  beforeEach(() => {
    for (const name of [
      ...tokenEnvironmentVariableNameList,
      "GH_HOST",
      "GITHUB_API_URL",
      "GITHUB_SERVER_URL",
    ]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("GITHUB_TOKEN", "ghp_test_token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test.each([
    {
      label: "GITHUB_API_URLが直接指定",
      env: { GITHUB_API_URL: "https://api.github.com" },
      expected: "https://api.github.com/repos/ncaq/konoka",
    },
    {
      label: "GITHUB_SERVER_URLがgithub.com",
      env: { GITHUB_SERVER_URL: "https://github.com" },
      expected: "https://api.github.com/repos/ncaq/konoka",
    },
    {
      label: "GITHUB_SERVER_URLがGHE",
      env: { GITHUB_SERVER_URL: "https://ghe.example.com" },
      expected: "https://ghe.example.com/api/v3/repos/ncaq/konoka",
    },
    {
      label: "GH_HOSTがgithub.com",
      env: { GH_HOST: "github.com" },
      expected: "https://api.github.com/repos/ncaq/konoka",
    },
    {
      label: "GH_HOSTがGHE",
      env: { GH_HOST: "ghe.example.com" },
      expected: "https://ghe.example.com/api/v3/repos/ncaq/konoka",
    },
    {
      label: "何も設定なし",
      env: {},
      expected: "https://api.github.com/repos/ncaq/konoka",
    },
  ])("「$label」の場合、`$expected`にリクエストが送られる", async ({ env, expected }) => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value);
    }
    const requests = mockFetchAndCaptureRequests();
    const octokit = await Effect.runPromise(
      createOctokitClient().pipe(Effect.provide(NodeServices.layer)),
    );
    // 書き込みのリクエストはOctokitが間隔を空けて送るので、待たされない読み取りで確かめます。
    await octokit.rest.repos.get({ owner: "ncaq", repo: "konoka" });
    expect(requests.map((request) => request.url)).toEqual([expected]);
  });

  test("生成したクライアントでPRを作成し、アサインとラベルを設定できる", async () => {
    const requests = mockFetchAndCaptureRequests();
    const octokit = await Effect.runPromise(
      createOctokitClient().pipe(Effect.provide(NodeServices.layer)),
    );
    const result = await Effect.runPromise(
      createPullRequest(pullRequestApiFromOctokit(octokit), {
        owner: "ncaq",
        repo: "konoka",
        head: "feat",
        base: "master",
        title: "title",
        body: "body",
        draft: false,
        assignees: ["ncaq"],
        labels: ["Type: Feature"],
      }),
    );
    expect(result).toEqual({
      number: 42,
      url: "https://github.com/ncaq/konoka/pull/42",
      maintainerCanModify: true,
      metadata: { status: "set" },
    });
    expect(requests).toEqual([
      {
        method: "POST",
        url: "https://api.github.com/repos/ncaq/konoka/pulls",
        body: {
          head: "feat",
          base: "master",
          title: "title",
          body: "body",
          maintainer_can_modify: true,
        },
      },
      {
        method: "PATCH",
        url: "https://api.github.com/repos/ncaq/konoka/issues/42",
        body: { assignees: ["ncaq"], labels: ["Type: Feature"] },
      },
    ]);
  });
});
