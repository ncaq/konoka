import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decodeReviewSubmission } from "../src/review-decoder";
import { buildFooterView, buildReviewBody } from "../src/review-metadata";
import { FakeCommandError, fakeChildProcessSpawner } from "./fake-command";

// `claude --version`の呼び出しを失敗させ、`Option.none`にフォールバックさせます。
const claudeFakeLayer = fakeChildProcessSpawner(() =>
  Effect.fail(new FakeCommandError({ message: "claude not installed in test environment" })),
);

// `claude --version`がバージョンを返す環境を模倣します。
const claudeVersionFakeLayer = fakeChildProcessSpawner(() =>
  Effect.succeed("2.1.234 (Claude Code)\n"),
);

// `baseInput`のリポジトリに対応するリンク先。
const repositoryUrl = "https://github.com/test-owner/test-repo";

const baseInput = {
  owner: "test-owner",
  repo: "test-repo",
  prNumber: 178,
  event: "COMMENT",
  body: "review body",
  headCommitId: "a214aef83b6ce8f",
} as const;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("KYOSEI_ACTION_VERSION", "");
  vi.stubEnv("GITHUB_ACTIONS", "");
  vi.stubEnv("GITHUB_SERVER_URL", "");
  vi.stubEnv("GITHUB_API_URL", "");
  vi.stubEnv("GH_HOST", "");
  vi.stubEnv("GITHUB_REPOSITORY", "");
  vi.stubEnv("GITHUB_RUN_ID", "");
  vi.stubEnv("CLAUDECODE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("decodeReviewSubmission with metadata", () => {
  test("metadata.modelを受け入れる", () => {
    const submission = decodeReviewSubmission(
      JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
    );
    expect(submission.metadata?.model).toBe("claude-opus-4-7");
  });

  test("metadataを省略できる", () => {
    const submission = decodeReviewSubmission(JSON.stringify(baseInput));
    expect(submission.metadata).toBeUndefined();
  });

  test("metadata内の未知のプロパティはエラー", () => {
    expect(() =>
      decodeReviewSubmission(
        JSON.stringify({ ...baseInput, metadata: { model: "x", unknown: "y" } }),
      ),
    ).toThrow();
  });

  test("metadata.modelが空文字ならエラー", () => {
    expect(() =>
      decodeReviewSubmission(JSON.stringify({ ...baseInput, metadata: { model: "" } })),
    ).toThrow();
  });

  test("metadata.claudeSecurityを受け入れる", () => {
    const claudeSecurity = {
      version: "0.13.1",
      effort: "low",
      durationSeconds: 33,
      agentTokens: 83749,
    } as const;
    const submission = decodeReviewSubmission(
      JSON.stringify({ ...baseInput, metadata: { claudeSecurity } }),
    );
    expect(submission.metadata?.claudeSecurity).toEqual(claudeSecurity);
  });

  test("metadata.claudeSecurityはeffortだけでも受け入れる", () => {
    const submission = decodeReviewSubmission(
      JSON.stringify({ ...baseInput, metadata: { claudeSecurity: { effort: "high" } } }),
    );
    expect(submission.metadata?.claudeSecurity).toEqual({ effort: "high" });
  });

  test.each([
    { label: "未知のeffort", claudeSecurity: { effort: "max" } },
    { label: "effortの欠落", claudeSecurity: { durationSeconds: 1 } },
    { label: "負の秒数", claudeSecurity: { effort: "low", durationSeconds: -1 } },
    { label: "小数のトークン数", claudeSecurity: { effort: "low", agentTokens: 1.5 } },
    { label: "SemVerでないバージョン", claudeSecurity: { effort: "low", version: "latest" } },
    { label: "未知のプロパティ", claudeSecurity: { effort: "low", unknown: "x" } },
  ])("metadata.claudeSecurityの「$label」はエラー", ({ claudeSecurity }) => {
    expect(() =>
      decodeReviewSubmission(JSON.stringify({ ...baseInput, metadata: { claudeSecurity } })),
    ).toThrow();
  });
});

describe("decodeReviewSubmission with internalErrors", () => {
  test("複数件の internalErrors を受け入れる", () => {
    const submission = decodeReviewSubmission(
      JSON.stringify({
        ...baseInput,
        internalErrors: [
          { subject: "first", body: "details 1" },
          { subject: "second", body: "details 2" },
        ],
      }),
    );
    expect(submission.internalErrors).toEqual([
      { subject: "first", body: "details 1" },
      { subject: "second", body: "details 2" },
    ]);
  });

  test("internalErrors の空配列も受け入れる", () => {
    const submission = decodeReviewSubmission(JSON.stringify({ ...baseInput, internalErrors: [] }));
    expect(submission.internalErrors).toEqual([]);
  });

  test("internalErrors を省略できる", () => {
    const submission = decodeReviewSubmission(JSON.stringify(baseInput));
    expect(submission.internalErrors).toBeUndefined();
  });

  test("subject が空文字ならエラー", () => {
    expect(() =>
      decodeReviewSubmission(
        JSON.stringify({ ...baseInput, internalErrors: [{ subject: "", body: "x" }] }),
      ),
    ).toThrow();
  });

  test("body が空文字ならエラー", () => {
    expect(() =>
      decodeReviewSubmission(
        JSON.stringify({ ...baseInput, internalErrors: [{ subject: "x", body: "" }] }),
      ),
    ).toThrow();
  });

  test("internalErrors 内の未知のプロパティはエラー", () => {
    expect(() =>
      decodeReviewSubmission(
        JSON.stringify({
          ...baseInput,
          internalErrors: [{ subject: "x", body: "y", unknown: "z" }],
        }),
      ),
    ).toThrow();
  });
});

describe("buildFooterView", () => {
  it.layer(claudeFakeLayer)((it) => {
    it.effect("ローカル実行で必須項目が埋まる", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
        );

        const view = yield* buildFooterView(submission, "https://github.com");

        expect(view.commit).toBe("a214aef83b6ce8f");
        expect(view.pr).toBe(178);
        expect(view.kyoseiVersion).toMatch(/^\d+\.\d+\.\d+/);
        expect(view.kyoseiActionVersion).toBe("unknown");
        expect(view.model).toBe("claude-opus-4-7");
        expect(view.execution).toBe("Claude Code CLI");
        expect(view.runUrl).toBeUndefined();
      }),
    );

    it.effect("GitHub Actions環境ではrunUrlが付く", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_ACTIONS", "true");
        vi.stubEnv("GITHUB_SERVER_URL", "https://github.com");
        vi.stubEnv("GITHUB_REPOSITORY", "ncaq/konoka");
        vi.stubEnv("GITHUB_RUN_ID", "123");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const view = yield* buildFooterView(submission, "https://github.com");

        expect(view.execution).toBe("GitHub Actions");
        expect(view.runUrl).toEqual(new URL("https://github.com/ncaq/konoka/actions/runs/123"));
      }),
    );

    it.effect("KYOSEI_ACTION_VERSIONが渡されればそれを採用", () =>
      Effect.gen(function* () {
        vi.stubEnv("KYOSEI_ACTION_VERSION", "1.4.0");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const view = yield* buildFooterView(submission, "https://github.com");

        expect(view.kyoseiActionVersion).toBe("1.4.0");
      }),
    );

    it.effect("metadata.model未指定ならmodelはunknown", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const view = yield* buildFooterView(submission, "https://github.com");

        expect(view.model).toBe("unknown");
      }),
    );
  });
});

describe("buildReviewBody", () => {
  it.layer(claudeFakeLayer)((it) => {
    it.effect("本体にフッターが追記される", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("review body");
        expect(output).toContain("<details>\n<summary>Review metadata</summary>");
        expect(output).toContain(
          `- Reviewed commit: [a214aef83b6ce8f](${repositoryUrl}/commit/a214aef83b6ce8f)`,
        );
        expect(output).toContain(`- PR: [#178](${repositoryUrl}/pull/178)`);
        expect(output).toContain("- Model: claude-opus-4-7");
        expect(output).toContain("</details>");
      }),
    );

    it.effect("マージベースが渡されればコミットページへのリンクになる", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, mergeBaseCommitId: "0fedcba9876543f" }),
        );

        const output = yield* buildReviewBody(submission);

        // レビューしたコミットの次の行に並びます。
        expect(output).toContain(
          [
            `- Reviewed commit: [a214aef83b6ce8f](${repositoryUrl}/commit/a214aef83b6ce8f)`,
            `- Merge base: [0fedcba9876543f](${repositoryUrl}/commit/0fedcba9876543f)`,
            `- PR: [#178](${repositoryUrl}/pull/178)`,
          ].join("\n"),
        );
      }),
    );

    it.effect("マージベースが渡されなければunknownをリンクなしで表示する", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("- Merge base: unknown\n");
      }),
    );

    it.effect("Claude Securityでスキャンした場合はモデルの次の行に利用量を表示する", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            metadata: {
              model: "claude-opus-4-7",
              claudeSecurity: {
                version: "0.13.1",
                effort: "low",
                durationSeconds: 33,
                agentTokens: 83749,
              },
            },
          }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          [
            "- Model: claude-opus-4-7",
            "- Claude Security: 0.13.1 (effort: low, duration: 33s, agent tokens: 83749)",
            "- Execution: unknown",
          ].join("\n"),
        );
      }),
    );

    it.effect("Claude Securityの分からない値は省き、バージョンはunknownにする", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { claudeSecurity: { effort: "medium" } } }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("- Claude Security: unknown (effort: medium)\n");
      }),
    );

    it.effect("Claude Securityでスキャンしなかった場合は行ごと出さない", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).not.toContain("Claude Security");
        expect(output).toContain("- Model: claude-opus-4-7\n- Execution: unknown");
      }),
    );

    it.effect("本体の裸のURLは<URL>で囲まれ、フッターのリンクはそのまま", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            body: "詳細は(https://github.com/ncaq/konoka/issues/537)を参照。",
          }),
        );

        const output = yield* buildReviewBody(submission);

        // 失敗時に実際の出力が差分で分かるよう、先頭行を取り出して比較します。
        expect(output.split("\n")[0]).toBe(
          "詳細は(<https://github.com/ncaq/konoka/issues/537>)を参照。",
        );
        expect(output).toContain(`- PR: [#178](${repositoryUrl}/pull/178)`);
      }),
    );

    it.effect("GITHUB_SERVER_URLが設定されていればそのホストのリンクになる", () =>
      Effect.gen(function* () {
        // 末尾スラッシュ付きでもダブルスラッシュにならないことを同時に確かめます。
        vi.stubEnv("GITHUB_SERVER_URL", "https://github.example.com/");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        const enterpriseUrl = "https://github.example.com/test-owner/test-repo";
        expect(output).toContain(
          `- Reviewed commit: [a214aef83b6ce8f](${enterpriseUrl}/commit/a214aef83b6ce8f)`,
        );
        expect(output).toContain(`- PR: [#178](${enterpriseUrl}/pull/178)`);
      }),
    );

    it.effect("GITHUB_API_URLだけが設定されていればそのホストのリンクになる", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_API_URL", "https://github.example.com/api/v3");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          "- PR: [#178](https://github.example.com/test-owner/test-repo/pull/178)",
        );
      }),
    );

    it.effect("GH_HOSTだけが設定されていればそのホストのリンクになる", () =>
      Effect.gen(function* () {
        vi.stubEnv("GH_HOST", "github.example.com");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          "- PR: [#178](https://github.example.com/test-owner/test-repo/pull/178)",
        );
      }),
    );

    it.effect("ホストを解決できない値なら公開GitHubへフォールバックする", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_SERVER_URL", "not a url");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(`- PR: [#178](${repositoryUrl}/pull/178)`);
      }),
    );

    it.effect("run URLもGITHUB_SERVER_URLの末尾スラッシュを正規化する", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_ACTIONS", "true");
        vi.stubEnv("GITHUB_SERVER_URL", "https://github.example.com/");
        vi.stubEnv("GITHUB_REPOSITORY", "ncaq/konoka");
        vi.stubEnv("GITHUB_RUN_ID", "123");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          "([run](https://github.example.com/ncaq/konoka/actions/runs/123))",
        );
      }),
    );

    it.effect("ownerやrepoに記号が含まれてもリンクが壊れない", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, owner: "test)owner", repo: "test]repo" }),
        );

        const output = yield* buildReviewBody(submission);

        const escapedUrl = "https://github.com/test%29owner/test%5Drepo";
        expect(output).toContain(`- PR: [#178](${escapedUrl}/pull/178)`);
        expect(output).toContain(
          `- Reviewed commit: [a214aef83b6ce8f](${escapedUrl}/commit/a214aef83b6ce8f)`,
        );
      }),
    );

    it.effect("ホスト名に記号が含まれる場合はリンクを貼らない", () =>
      Effect.gen(function* () {
        vi.stubEnv("GH_HOST", "github.example.com)evil");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("- Reviewed commit: a214aef83b6ce8f\n");
        expect(output).toContain("- PR: #178\n");
      }),
    );

    it.effect("バージョンを取得できた項目はリリースページへのリンクになる", () =>
      Effect.gen(function* () {
        vi.stubEnv("KYOSEI_ACTION_VERSION", "2.4.0");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        const releaseUrl = "https://github.com/ncaq/kyosei-action/releases/tag/v2.4.0";
        expect(output).toContain(`- kyosei-action: [2.4.0](${releaseUrl})`);
      }),
    );

    it.effect("バージョンがunknownの項目はリンクなし", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("- kyosei-action: unknown\n");
        expect(output).toContain("- Claude Code: unknown\n");
      }),
    );

    it.effect("kyoseiバージョンとModelには意図的にリンクを貼らない", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
        );

        const output = yield* buildReviewBody(submission);

        // 対応するリンク先が存在しないため、値が取得できていてもリンクは貼りません。
        expect(output).toMatch(/- kyosei: \d+\.\d+\.\d+\n/);
        expect(output).toContain("- Model: claude-opus-4-7\n");
      }),
    );

    it.effect("GitHub Actions環境ではrun URLリンクが含まれる", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_ACTIONS", "true");
        vi.stubEnv("GITHUB_SERVER_URL", "https://github.com");
        vi.stubEnv("GITHUB_REPOSITORY", "ncaq/konoka");
        vi.stubEnv("GITHUB_RUN_ID", "123");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          "- Execution: GitHub Actions ([run](https://github.com/ncaq/konoka/actions/runs/123))",
        );
      }),
    );

    it.effect("ローカル実行ではrunリンクが付かない", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("- Execution: Claude Code CLI\n");
        expect(output).not.toContain("[run]");
      }),
    );

    it.effect("internalErrors が複数件あれば見出しとbodyが順に出る", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            internalErrors: [
              { subject: "agent failed", body: "first error description" },
              { subject: "fetch timeout", body: "second error description" },
            ],
          }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).toContain("\n## Internal errors\n");
        // 見出しは1つだけ
        expect(output.match(/## Internal errors/g)?.length).toBe(1);
        expect(output).toContain("### agent failed\n\nfirst error description");
        expect(output).toContain("### fetch timeout\n\nsecond error description");
      }),
    );

    it.effect("body内のMarkdown(コードブロック含む)はそのまま展開される", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            internalErrors: [
              {
                subject: "agent crashed",
                body: "実行中に以下のエラーが発生しました。\n\n```\nError: foo\n  at bar\n```",
              },
            ],
          }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).toContain(
          "### agent crashed\n\n実行中に以下のエラーが発生しました。\n\n```\nError: foo\n  at bar\n```",
        );
      }),
    );

    it.effect("internalErrors 未指定なら Internal errors 見出しが出ない", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        expect(output).not.toContain("Internal errors");
      }),
    );

    it.effect("internalErrors が空配列でも Internal errors 見出しが出ない", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, internalErrors: [] }),
        );

        const output = yield* buildReviewBody(submission);

        expect(output).not.toContain("Internal errors");
      }),
    );

    it.effect("Internal errors セクションは body の後・フッターの前に並ぶ", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            body: "review summary text",
            internalErrors: [{ subject: "agent failed", body: "Error" }],
          }),
        );

        const output = yield* buildReviewBody(submission);

        const bodyIndex = output.indexOf("review summary text");
        const errorsIndex = output.indexOf("## Internal errors");
        const footerIndex = output.indexOf("<details>");
        expect(bodyIndex).toBeGreaterThanOrEqual(0);
        expect(errorsIndex).toBeGreaterThan(bodyIndex);
        expect(footerIndex).toBeGreaterThan(errorsIndex);
      }),
    );
  });

  it.layer(claudeVersionFakeLayer)((it) => {
    it.effect("Claude Codeのバージョンはリリースページへのリンクになる", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const output = yield* buildReviewBody(submission);

        const releaseUrl = "https://github.com/anthropics/claude-code/releases/tag/v2.1.234";
        expect(output).toContain(`- Claude Code: [2.1.234](${releaseUrl})`);
      }),
    );
  });
});
