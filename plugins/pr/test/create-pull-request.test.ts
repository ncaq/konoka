import { Effect } from "effect";
import { RequestError } from "octokit";
import { describe, expect, it } from "vitest";
import {
  type CreatePullParams,
  type CreatePullRequestInput,
  type PullRequestApi,
  PullRequestCreationError,
  type UpdateIssueParams,
  createPullRequest,
  describeCause,
  formatCreatePullRequest,
} from "../src/create-pull-request";

const input = {
  owner: "ncaq",
  repo: "konoka",
  head: "feat",
  base: "master",
  title: "feat: 機能を足します",
  body: "本文",
  draft: false,
  assignees: ["ncaq"],
  labels: ["Type: Feature"],
} as const satisfies CreatePullRequestInput;

/** GitHubが返すHTTPエラーを模倣します。 */
function requestError(status: number, message: string, data?: unknown): RequestError {
  const request = { method: "POST", url: "https://api.github.com/x", headers: {} } as const;
  return new RequestError(message, status, {
    request,
    ...(data === undefined ? {} : { response: { status, url: request.url, headers: {}, data } }),
  });
}

interface FakeApi {
  readonly api: PullRequestApi;
  readonly createCalls: CreatePullParams[];
  readonly updateCalls: UpdateIssueParams[];
}

/**
 * 呼び出しを記録するフェイクのAPI。
 * `createPull`と`updateIssue`の振る舞いは引数で差し替えます。
 */
function fakeApi(
  overrides: {
    readonly createPull?: PullRequestApi["createPull"];
    readonly updateIssue?: PullRequestApi["updateIssue"];
  } = {},
): FakeApi {
  const createCalls: CreatePullParams[] = [];
  const updateCalls: UpdateIssueParams[] = [];
  const createPull =
    overrides.createPull ??
    (() => Promise.resolve({ number: 42, html_url: "https://github.com/ncaq/konoka/pull/42" }));
  const updateIssue = overrides.updateIssue ?? (() => Promise.resolve());
  return {
    api: {
      createPull: (params) => {
        createCalls.push(params);
        return createPull(params);
      },
      updateIssue: (params) => {
        updateCalls.push(params);
        return updateIssue(params);
      },
    },
    createCalls,
    updateCalls,
  };
}

describe("createPullRequest", () => {
  it("PRを作成してから、作成したPRにアサインとラベルを設定する", async () => {
    const fake = fakeApi();
    const result = await Effect.runPromise(createPullRequest(fake.api, input));
    expect(result).toEqual({
      number: 42,
      url: "https://github.com/ncaq/konoka/pull/42",
      maintainerCanModify: true,
      metadata: { status: "set" },
    });
    expect(fake.createCalls).toEqual([
      {
        owner: "ncaq",
        repo: "konoka",
        head: "feat",
        base: "master",
        title: "feat: 機能を足します",
        body: "本文",
        maintainer_can_modify: true,
      },
    ]);
    expect(fake.updateCalls).toEqual([
      {
        owner: "ncaq",
        repo: "konoka",
        issue_number: 42,
        assignees: ["ncaq"],
        labels: ["Type: Feature"],
      },
    ]);
  });

  it("draftが有効な場合だけ`draft`を渡す", async () => {
    const fake = fakeApi();
    await Effect.runPromise(createPullRequest(fake.api, { ...input, draft: true }));
    expect(fake.createCalls).toMatchObject([{ draft: true }]);
    const withoutDraft = fakeApi();
    await Effect.runPromise(createPullRequest(withoutDraft.api, input));
    expect(withoutDraft.createCalls[0]).not.toHaveProperty("draft");
  });

  it("forkからのPRの`head`をそのまま渡す", async () => {
    const fake = fakeApi();
    await Effect.runPromise(
      createPullRequest(fake.api, { ...input, owner: "NixOS", repo: "nixpkgs", head: "ncaq:feat" }),
    );
    expect(fake.createCalls).toMatchObject([
      { owner: "NixOS", repo: "nixpkgs", head: "ncaq:feat" },
    ]);
  });

  it("検証に失敗したら`maintainer_can_modify`を外して作成し直す", async () => {
    const fake = fakeApi({
      createPull: (params) =>
        params.maintainer_can_modify === true
          ? Promise.reject(requestError(422, "Validation Failed"))
          : Promise.resolve({ number: 7, html_url: "https://github.com/NixOS/nixpkgs/pull/7" }),
    });
    const result = await Effect.runPromise(createPullRequest(fake.api, input));
    expect(result).toMatchObject({ number: 7, maintainerCanModify: false });
    expect(fake.createCalls).toHaveLength(2);
    expect(fake.createCalls[1]).not.toHaveProperty("maintainer_can_modify");
    expect(fake.updateCalls).toMatchObject([{ issue_number: 7 }]);
  });

  it("作成し直しても失敗したら、その失敗を報告して、アサインとラベルは設定しない", async () => {
    const fake = fakeApi({
      createPull: () =>
        Promise.reject(
          requestError(422, "Validation Failed", {
            errors: [{ message: "A pull request already exists for ncaq:feat." }],
          }),
        ),
    });
    const failure = await Effect.runPromise(Effect.flip(createPullRequest(fake.api, input)));
    expect(failure).toBeInstanceOf(PullRequestCreationError);
    expect(failure.message).toContain("A pull request already exists for ncaq:feat.");
    expect(fake.createCalls).toHaveLength(2);
    expect(fake.updateCalls).toEqual([]);
  });

  it("検証以外の失敗では作成し直さない", async () => {
    const fake = fakeApi({ createPull: () => Promise.reject(requestError(404, "Not Found")) });
    const failure = await Effect.runPromise(Effect.flip(createPullRequest(fake.api, input)));
    expect(failure).toBeInstanceOf(PullRequestCreationError);
    expect(failure.message).toContain("Not Found (HTTP 404)");
    expect(fake.createCalls).toHaveLength(1);
  });

  it("アサインとラベルの設定に失敗しても、PRの作成は成功として返す", async () => {
    const fake = fakeApi({
      updateIssue: () => Promise.reject(requestError(403, "Must have admin rights")),
    });
    const result = await Effect.runPromise(createPullRequest(fake.api, input));
    expect(result).toEqual({
      number: 42,
      url: "https://github.com/ncaq/konoka/pull/42",
      maintainerCanModify: true,
      metadata: { status: "failed", reason: "Must have admin rights (HTTP 403)" },
    });
  });

  it("アサインもラベルも無ければ設定のAPIを呼ばない", async () => {
    const fake = fakeApi();
    const result = await Effect.runPromise(
      createPullRequest(fake.api, { ...input, assignees: [], labels: [] }),
    );
    expect(result.metadata).toEqual({ status: "skipped" });
    expect(fake.updateCalls).toEqual([]);
  });

  it("ラベルが無ければ`labels`を渡さず、アサインだけを設定する", async () => {
    const fake = fakeApi();
    await Effect.runPromise(createPullRequest(fake.api, { ...input, labels: [] }));
    expect(fake.updateCalls).toEqual([
      { owner: "ncaq", repo: "konoka", issue_number: 42, assignees: ["ncaq"] },
    ]);
  });
});

describe("describeCause", () => {
  it("応答の内容があれば含める", () => {
    expect(describeCause(requestError(422, "Validation Failed", { errors: ["x"] }))).toBe(
      'Validation Failed (HTTP 422)\n{"errors":["x"]}',
    );
  });

  it("`Error`はメッセージを、それ以外は文字列化した値を返す", () => {
    expect(describeCause(new Error("network down"))).toBe("network down");
    expect(describeCause("oops")).toBe("oops");
  });
});

describe("formatCreatePullRequest", () => {
  it("結果を`key=value`の形で1行ずつ出力する", () => {
    expect(
      formatCreatePullRequest({
        number: 42,
        url: "https://github.com/ncaq/konoka/pull/42",
        maintainerCanModify: true,
        metadata: { status: "failed", reason: "forbidden" },
      }),
    ).toBe(
      [
        "number=42",
        "url=https://github.com/ncaq/konoka/pull/42",
        "maintainer_can_modify=true",
        "metadata=failed",
        "",
      ].join("\n"),
    );
  });
});
