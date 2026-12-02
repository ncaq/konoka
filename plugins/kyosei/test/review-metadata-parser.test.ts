import { it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decodeReviewSubmission } from "../src/review-decoder";
import { buildReviewBody } from "../src/review-metadata";
import { parseFooterMetadata } from "../src/review-metadata-parser";
import { FakeCommandError, fakeChildProcessSpawner } from "./fake-command";

const claudeFakeLayer = fakeChildProcessSpawner(() =>
  Effect.fail(new FakeCommandError({ message: "claude not installed in test environment" })),
);

// `claude --version`がバージョンを返す環境を模倣します。
const claudeVersionFakeLayer = fakeChildProcessSpawner(() =>
  Effect.succeed("2.1.234 (Claude Code)\n"),
);

const baseInput = {
  owner: "test-owner",
  repo: "test-repo",
  prNumber: 178,
  event: "COMMENT",
  body: "review summary",
  headCommitId: "a214aef83b6ce8f",
} as const;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("KYOSEI_ACTION_VERSION", "");
  vi.stubEnv("GITHUB_ACTIONS", "");
  vi.stubEnv("GITHUB_SERVER_URL", "");
  vi.stubEnv("GITHUB_REPOSITORY", "");
  vi.stubEnv("GITHUB_RUN_ID", "");
  vi.stubEnv("CLAUDECODE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** PR行とレビューしたコミットを差し替えられるフッターを組み立てます。 */
function footerLines({
  pr = "- PR: #178",
  commit = "a214aef83b6ce8f",
}: {
  pr?: string;
  commit?: string;
}): string {
  return [
    "<details>",
    "<summary>Review metadata</summary>",
    "",
    `- Reviewed commit: ${commit}`,
    pr,
    "- kyosei: 3.3.0",
    "- kyosei-action: unknown",
    "- Claude Code: unknown",
    "- Model: claude-opus-4-7",
    "- Execution: Claude Code CLI",
    "",
    "</details>",
  ].join("\n");
}

describe("parseFooterMetadata", () => {
  it.layer(claudeFakeLayer)((it) => {
    it.effect("ローカル実行で生成したフッターを往復で復元できる", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, metadata: { model: "claude-opus-4-7" } }),
        );

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.commit).toBe("a214aef83b6ce8f");
          expect(restored.value.pr).toBe(178);
          expect(restored.value.model).toBe("claude-opus-4-7");
          expect(restored.value.execution).toBe("Claude Code CLI");
          expect(restored.value.runUrl).toBeUndefined();
        }
      }),
    );

    it.effect("GitHub Actions環境のrunUrl付きフッターを往復で復元できる", () =>
      Effect.gen(function* () {
        vi.stubEnv("GITHUB_ACTIONS", "true");
        vi.stubEnv("GITHUB_SERVER_URL", "https://github.com");
        vi.stubEnv("GITHUB_REPOSITORY", "ncaq/konoka");
        vi.stubEnv("GITHUB_RUN_ID", "123");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.execution).toBe("GitHub Actions");
          expect(restored.value.runUrl).toEqual(
            new URL("https://github.com/ncaq/konoka/actions/runs/123"),
          );
        }
      }),
    );
  });

  it.layer(claudeFakeLayer)((it) => {
    it.effect("ownerやrepoに記号が含まれるフッターも往復で復元できる", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, owner: "test)owner", repo: "test]repo" }),
        );

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.commit).toBe("a214aef83b6ce8f");
          expect(restored.value.pr).toBe(178);
        }
      }),
    );
  });

  it.layer(claudeFakeLayer)((it) => {
    it.effect("マージベースを記録したフッターを往復で復元できる", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(
          JSON.stringify({ ...baseInput, mergeBaseCommitId: "0fedcba9876543f" }),
        );

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.commit).toBe("a214aef83b6ce8f");
          expect(restored.value.mergeBase).toBe("0fedcba9876543f");
          expect(restored.value.pr).toBe(178);
        }
      }),
    );

    it.effect("マージベースを取得できなかったフッターはunknownとして往復で復元できる", () =>
      Effect.gen(function* () {
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(body).toContain("- Merge base: unknown\n");
        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.commit).toBe("a214aef83b6ce8f");
          expect(restored.value.mergeBase).toBe("unknown");
        }
      }),
    );

    it.effect("Claude Securityの行があるフッターも往復で復元できる", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        const submission = decodeReviewSubmission(
          JSON.stringify({
            ...baseInput,
            metadata: {
              model: "claude-opus-4-7",
              claudeSecurity: { version: "0.13.1", effort: "low", durationSeconds: 33 },
            },
          }),
        );

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        expect(body).toContain("- Claude Security: 0.13.1 (effort: low, duration: 33s)\n");
        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.commit).toBe("a214aef83b6ce8f");
          expect(restored.value.model).toBe("claude-opus-4-7");
          expect(restored.value.execution).toBe("Claude Code CLI");
        }
      }),
    );
  });

  it.layer(claudeVersionFakeLayer)((it) => {
    it.effect("リリースページリンク付きのフッターを往復で復元できる", () =>
      Effect.gen(function* () {
        vi.stubEnv("CLAUDECODE", "1");
        vi.stubEnv("KYOSEI_ACTION_VERSION", "2.4.0");
        const submission = decodeReviewSubmission(JSON.stringify(baseInput));

        const body = yield* buildReviewBody(submission);
        const restored = parseFooterMetadata(body);

        // レンダラとパーサの書式ずれはリンク付きの行で起きるため、
        // リンクが付く条件を揃えた上で往復させます。
        expect(body).toContain("- kyosei-action: [2.4.0](");
        expect(body).toContain("- Claude Code: [2.1.234](");
        expect(Option.isSome(restored)).toBe(true);
        if (Option.isSome(restored)) {
          expect(restored.value.kyoseiActionVersion).toBe("2.4.0");
          expect(restored.value.claudeCodeVersion).toBe("2.1.234");
        }
      }),
    );
  });

  test("メタデータブロックが存在しない場合はNone", () => {
    expect(parseFooterMetadata("just a body without metadata")).toEqual(Option.none());
  });

  test("`<summary>`が異なるdetailsブロックは無視してNone", () => {
    const body = "<details>\n<summary>Other</summary>\n\n- Reviewed commit: abcdef1\n\n</details>";
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("Reviewed commitが欠落していればNone", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: unknown",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("commitがSHA形式でなければNone", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: not-a-sha",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: unknown",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("リンク付きのフッターから表示テキストの値を復元する", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: [a214aef83b6ce8f](https://github.com/ncaq/konoka/commit/a214aef83b6ce8f)",
      "- PR: [#178](https://github.com/ncaq/konoka/pull/178)",
      "- kyosei: 3.3.0",
      "- kyosei-action: [2.4.0](https://github.com/ncaq/kyosei-action/releases/tag/v2.4.0)",
      "- Claude Code: [2.1.234](https://github.com/anthropics/claude-code/releases/tag/v2.1.234)",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
      expect(restored.value.pr).toBe(178);
      expect(restored.value.kyoseiActionVersion).toBe("2.4.0");
      expect(restored.value.claudeCodeVersion).toBe("2.1.234");
    }
  });

  test("マージベースの行が無い過去のフッターも復元でき、マージベースはunknownになる", () => {
    // `footerLines`は、マージベースを記録するようになる前の形式のフッターを組み立てます。
    const restored = parseFooterMetadata(footerLines({}));

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
      expect(restored.value.mergeBase).toBe("unknown");
      expect(restored.value.pr).toBe(178);
    }
  });

  test("マージベースがSHA形式でなければunknownになる", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- Merge base: not-a-sha",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: unknown",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
      expect(restored.value.mergeBase).toBe("unknown");
    }
  });

  test("リンク導入前に投稿された形式のフッターも復元できる", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: 2.4.0",
      "- Claude Code: 2.1.234",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
      expect(restored.value.pr).toBe(178);
      expect(restored.value.kyoseiActionVersion).toBe("2.4.0");
      expect(restored.value.claudeCodeVersion).toBe("2.1.234");
    }
  });

  test("PR番号が数値でなければNone", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- PR: [#one-seven-eight](https://github.com/ncaq/konoka/pull/178)",
      "- kyosei: 3.3.0",
      "- kyosei-action: unknown",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("閉じていないリンクは次の行を巻き込まない", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: [2.4.0](https://example.com",
      "- Claude Code: [2.1.234](https://github.com/anthropics/claude-code/releases/tag/v2.1.234)",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      // 閉じていないリンクは値として解釈できないため`unknown`になります。
      expect(restored.value.kyoseiActionVersion).toBe("unknown");
      // 次の行は巻き込まれずそのまま復元できます。
      expect(restored.value.claudeCodeVersion).toBe("2.1.234");
    }
  });

  test("リンクの後ろに余計な文字がある行はNone", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- PR: #178",
      "- kyosei: 3.3.0",
      "- kyosei-action: [2.4.0](https://example.com/x) 余計な文字列",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("PR番号に`#`が無ければNone", () => {
    const body = footerLines({ pr: "- PR: 178" });
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("PR番号の後ろに文字が続けばNone", () => {
    const body = footerLines({ pr: "- PR: #178 (draft)" });
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("要約にフッターと同じ形のブロックがあっても末尾のフッターを復元する", () => {
    // 要約はLLMが書く文章なので、レビュー対象のPRに誘導されて偽のフッターを含み得ます。
    const body = [
      "このPRが追加するテンプレートは以下の通りです。",
      footerLines({ commit: "bbbbbbb" }),
      footerLines({ commit: "a214aef83b6ce8f" }),
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
    }
  });

  test("要約に別のdetailsブロックがあっても末尾のフッターを復元する", () => {
    const body = [
      "<details>",
      "<summary>補足</summary>",
      "",
      "折りたたんだ補足です。",
      "",
      "</details>",
      footerLines({}),
    ].join("\n");

    const restored = parseFooterMetadata(body);

    expect(Option.isSome(restored)).toBe(true);
    if (Option.isSome(restored)) {
      expect(restored.value.commit).toBe("a214aef83b6ce8f");
    }
  });

  test("フッターの後ろに別のdetailsブロックがあればNone", () => {
    const body = [footerLines({}), "<details>", "<summary>補足</summary>", "", "</details>"].join(
      "\n",
    );
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("フッターの後ろに文章が続けばNone", () => {
    const body = `${footerLines({})}\n\n追記です。`;
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("フッターの後ろが空白だけなら復元できる", () => {
    const restored = parseFooterMetadata(`${footerLines({})}\n \n`);
    expect(Option.isSome(restored)).toBe(true);
  });

  test("フッターが閉じていなければNone", () => {
    const body = footerLines({}).replace("\n</details>", "");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });

  test("kyoseiバージョンがSemVer形式でなければNone(将来のフォーマット変更時のフェイルセーフ)", () => {
    const body = [
      "<details>",
      "<summary>Review metadata</summary>",
      "",
      "- Reviewed commit: a214aef83b6ce8f",
      "- PR: #178",
      "- kyosei: not-semver",
      "- kyosei-action: unknown",
      "- Claude Code: unknown",
      "- Model: claude-opus-4-7",
      "- Execution: Claude Code CLI",
      "",
      "</details>",
    ].join("\n");
    expect(parseFooterMetadata(body)).toEqual(Option.none());
  });
});
