import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { type Octokit, RequestError } from "octokit";
import { expect, vi } from "vitest";
import {
  type CreatePullRequestInput,
  GitHubApiError,
  UnknownLabelsError,
  createPullRequest,
} from "../src/create-pull-request";

/** テスト用の最小限の入力。 */
const baseInput = {
  owner: "ncaq",
  repo: "konoka",
  head: "feat",
  base: "master",
  title: "feat: タイトル",
  body: "本文",
  draft: false,
  assignees: [],
  labels: [],
} as const satisfies CreatePullRequestInput;

/** GitHub APIが返すエラーを模倣します。 */
function requestError(status: number, message: string): RequestError {
  return new RequestError(message, status, {
    request: { method: "POST", url: "https://api.github.com/repos/ncaq/konoka/pulls", headers: {} },
  });
}

interface UpdateParameters {
  readonly assignees?: readonly string[];
  readonly labels?: readonly string[];
}

/**
 * テスト用のOctokit。
 * リポジトリには`enhancement`と`bug`のラベルが定義されていて、
 * 認証済みのユーザは`ncaq`です。
 * issueの更新は、指定されたアサインとラベルをそのまま設定できたものとして応答します。
 */
function createMockOctokit(): Octokit {
  return {
    paginate: vi.fn().mockResolvedValue([{ name: "enhancement" }, { name: "bug" }]),
    rest: {
      users: {
        getAuthenticated: vi.fn().mockResolvedValue({ data: { login: "ncaq" } }),
      },
      issues: {
        listLabelsForRepo: vi.fn(),
        update: vi.fn().mockImplementation((parameters: UpdateParameters) =>
          Promise.resolve({
            data: {
              assignees: (parameters.assignees ?? []).map((login) => ({ login })),
              labels: (parameters.labels ?? []).map((name) => ({ name })),
            },
          }),
        ),
      },
      pulls: {
        create: vi.fn().mockResolvedValue({
          data: { number: 42, html_url: "https://github.com/ncaq/konoka/pull/42" },
        }),
      },
    },
  } as unknown as Octokit;
}

describe("createPullRequest", () => {
  it.effect("`maintainer_can_modify`を有効にしてPRを作成する", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      const result = yield* createPullRequest(octokit, baseInput);

      expect(vi.mocked(octokit.rest.pulls.create).mock.calls).toEqual([
        [
          {
            owner: "ncaq",
            repo: "konoka",
            head: "feat",
            base: "master",
            title: "feat: タイトル",
            body: "本文",
            maintainer_can_modify: true,
          },
        ],
      ]);
      expect(result).toEqual({
        number: 42,
        url: "https://github.com/ncaq/konoka/pull/42",
        maintainerCanModify: true,
        assignees: [],
        labels: [],
        warnings: [],
      });
    }),
  );

  it.effect("draftを指定するとdraftのPRとして作成する", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      yield* createPullRequest(octokit, { ...baseInput, draft: true });

      expect(vi.mocked(octokit.rest.pulls.create).mock.calls[0]?.[0]?.draft).toBe(true);
    }),
  );

  it.effect("アサインとラベルが無ければissueを更新しない", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      yield* createPullRequest(octokit, baseInput);

      expect(octokit.rest.users.getAuthenticated).not.toHaveBeenCalled();
      expect(octokit.paginate).not.toHaveBeenCalled();
      expect(octokit.rest.issues.update).not.toHaveBeenCalled();
    }),
  );

  it.effect("作成したPRに1回の更新でアサインとラベルを設定する", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      const result = yield* createPullRequest(octokit, {
        ...baseInput,
        assignees: ["octocat"],
        labels: ["enhancement", "bug"],
      });

      expect(vi.mocked(octokit.rest.issues.update).mock.calls).toEqual([
        [
          {
            owner: "ncaq",
            repo: "konoka",
            issue_number: 42,
            assignees: ["octocat"],
            labels: ["enhancement", "bug"],
          },
        ],
      ]);
      expect(result.assignees).toEqual(["octocat"]);
      expect(result.labels).toEqual(["enhancement", "bug"]);
      expect(result.warnings).toEqual([]);
    }),
  );

  it.effect("`@me`を認証済みのユーザに解決し、重複を除く", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      const result = yield* createPullRequest(octokit, {
        ...baseInput,
        assignees: ["@me", "ncaq", "octocat"],
      });

      expect(octokit.rest.users.getAuthenticated).toHaveBeenCalledTimes(1);
      expect(vi.mocked(octokit.rest.issues.update).mock.calls[0]?.[0]?.assignees).toEqual([
        "ncaq",
        "octocat",
      ]);
      expect(result.assignees).toEqual(["ncaq", "octocat"]);
    }),
  );

  it.effect("定義されていないラベルがあればPRを作成せずに失敗する", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      const error = yield* Effect.flip(
        createPullRequest(octokit, { ...baseInput, labels: ["enhancement", "Bug", "nope"] }),
      );

      expect(error).toBeInstanceOf(UnknownLabelsError);
      expect(error).toMatchObject({ labels: ["Bug", "nope"] });
      expect(octokit.rest.pulls.create).not.toHaveBeenCalled();
      expect(octokit.rest.issues.update).not.toHaveBeenCalled();
    }),
  );

  it.effect("`@me`を解決できなければPRを作成せずに失敗する", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      vi.mocked(octokit.rest.users.getAuthenticated).mockRejectedValue(
        requestError(403, "Resource not accessible by integration"),
      );
      const error = yield* Effect.flip(
        createPullRequest(octokit, { ...baseInput, assignees: ["@me"] }),
      );

      expect(error).toBeInstanceOf(GitHubApiError);
      expect(error.message).toContain("Failed to get the authenticated user");
      expect(octokit.rest.pulls.create).not.toHaveBeenCalled();
    }),
  );

  it.effect("422で拒否されたら`maintainer_can_modify`を省いて1回だけ作成し直す", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      vi.mocked(octokit.rest.pulls.create).mockRejectedValueOnce(
        requestError(422, "Validation Failed: fork collab"),
      );
      const result = yield* createPullRequest(octokit, { ...baseInput, head: "org:feat" });

      const calls = vi.mocked(octokit.rest.pulls.create).mock.calls;
      expect(calls.map((call) => call[0]?.maintainer_can_modify)).toEqual([true, undefined]);
      expect(calls[1]?.[0]).not.toHaveProperty("maintainer_can_modify");
      expect(result.maintainerCanModify).toBe(false);
      expect(result.url).toBe("https://github.com/ncaq/konoka/pull/42");
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("Validation Failed: fork collab");
    }),
  );

  it.effect("作成し直しても失敗したらその失敗を返す", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      vi.mocked(octokit.rest.pulls.create).mockRejectedValue(
        requestError(422, "Validation Failed: A pull request already exists for ncaq:feat."),
      );
      const error = yield* Effect.flip(createPullRequest(octokit, baseInput));

      expect(error).toBeInstanceOf(GitHubApiError);
      expect(error.message).toContain("A pull request already exists");
      expect(octokit.rest.pulls.create).toHaveBeenCalledTimes(2);
      expect(octokit.rest.issues.update).not.toHaveBeenCalled();
    }),
  );

  it.effect("422以外の失敗では作成し直さない", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      vi.mocked(octokit.rest.pulls.create).mockRejectedValue(requestError(403, "Forbidden"));
      const error = yield* Effect.flip(createPullRequest(octokit, baseInput));

      expect(error).toBeInstanceOf(GitHubApiError);
      expect(octokit.rest.pulls.create).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("アサインとラベルの設定に失敗してもPRの作成は成功として警告を返す", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      vi.mocked(octokit.rest.issues.update).mockRejectedValue(requestError(403, "Forbidden"));
      const result = yield* createPullRequest(octokit, {
        ...baseInput,
        assignees: ["@me"],
        labels: ["bug"],
      });

      expect(result.url).toBe("https://github.com/ncaq/konoka/pull/42");
      expect(result.assignees).toEqual([]);
      expect(result.labels).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("Failed to set assignees and labels");
    }),
  );

  it.effect("黙って無視されたアサインとラベルを警告にする", () =>
    Effect.gen(function* () {
      const octokit = createMockOctokit();
      // push権限が無いと、APIは失敗せずにアサインとラベルを無視します。
      vi.mocked(octokit.rest.issues.update).mockResolvedValue({
        data: { assignees: [], labels: [] },
      } as unknown as Awaited<ReturnType<Octokit["rest"]["issues"]["update"]>>);
      const result = yield* createPullRequest(octokit, {
        ...baseInput,
        assignees: ["@me"],
        labels: ["bug"],
      });

      expect(result.assignees).toEqual([]);
      expect(result.labels).toEqual([]);
      expect(result.warnings).toEqual([
        "Assignees were not set: ncaq.",
        "Labels were not set: bug.",
      ]);
    }),
  );
});
