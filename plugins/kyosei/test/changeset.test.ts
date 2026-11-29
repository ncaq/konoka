import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Octokit } from "octokit";
import { describe, expect, vi } from "vitest";
import { getCommitLog, getDiff } from "../src/changeset";
import type { GitHubOutputContext, LocalOutputContext } from "../src/context-type";
import { fakeChildProcessSpawner } from "./fake-command";

const noGitLayer = fakeChildProcessSpawner(() =>
  Effect.die(new Error("git should not be invoked in GitHub mode")),
);

const githubContext: GitHubOutputContext = {
  output: "github",
  host: "github.com",
  pr: { owner: "test-owner", repo: "test-repo", prNumber: 42 },
};

describe("getDiff", () => {
  describe("GitHub出力モード", () => {
    it.effect("PRのdiffを取得する", () =>
      Effect.gen(function* () {
        const octokit = {
          rest: {
            pulls: {
              get: vi.fn().mockResolvedValue({ data: "diff content here" }),
            },
          },
        } as unknown as Octokit;

        const diff = yield* getDiff(octokit, githubContext);

        expect(diff).toBe("diff content here");
        expect(octokit.rest.pulls.get).toHaveBeenCalledWith({
          owner: "test-owner",
          repo: "test-repo",
          pull_number: 42,
          mediaType: { format: "diff" },
        });
      }).pipe(Effect.provide(noGitLayer)),
    );

    it.effect("diffレスポンスが文字列でない場合は失敗する", () =>
      Effect.gen(function* () {
        const octokit = {
          rest: {
            pulls: {
              get: vi.fn().mockResolvedValue({ data: { not: "a string" } }),
            },
          },
        } as unknown as Octokit;

        const error = yield* Effect.flip(getDiff(octokit, githubContext));
        expect(error.message).toContain("unexpected response type for diff");
      }).pipe(Effect.provide(noGitLayer)),
    );
  });

  describe("ローカル出力モード", () => {
    it.effect("remoteNameがある場合はremoteName/baseBranch...HEADでdiffを取得する", () =>
      Effect.gen(function* () {
        const context: LocalOutputContext = {
          output: "local",
          baseBranch: "master",
          remoteName: "origin",
        };
        const calls: { command: string; args: readonly string[] }[] = [];
        const layer = fakeChildProcessSpawner((command, args) => {
          calls.push({ command, args });
          return Effect.succeed("local diff");
        });

        const diff = yield* getDiff({} as Octokit, context).pipe(Effect.provide(layer));

        expect(diff).toBe("local diff");
        expect(calls).toEqual([
          { command: "git", args: ["diff", "--end-of-options", "origin/master...HEAD"] },
        ]);
      }),
    );

    it.effect("remoteNameがない場合はbaseBranch...HEADでdiffを取得する", () =>
      Effect.gen(function* () {
        const context: LocalOutputContext = {
          output: "local",
          baseBranch: "master",
        };
        const calls: { command: string; args: readonly string[] }[] = [];
        const layer = fakeChildProcessSpawner((command, args) => {
          calls.push({ command, args });
          return Effect.succeed("");
        });

        yield* getDiff({} as Octokit, context).pipe(Effect.provide(layer));

        expect(calls).toEqual([
          { command: "git", args: ["diff", "--end-of-options", "master...HEAD"] },
        ]);
      }),
    );
  });
});

describe("getCommitLog", () => {
  describe("GitHub出力モード", () => {
    it.effect("PRのコミットログと最後のコミットのSHAを取得する", () =>
      Effect.gen(function* () {
        const octokit = {
          rest: {
            pulls: {
              listCommits: vi.fn(),
            },
          },
          paginate: vi.fn().mockResolvedValue([
            {
              sha: "abc123",
              commit: {
                author: { name: "Test Author", date: "2026-01-01T00:00:00Z" },
                message: "first commit message",
              },
            },
            {
              sha: "def456",
              commit: {
                author: { name: "Test Author", date: "2026-01-02T00:00:00Z" },
                message: "second commit message",
              },
            },
          ]),
        } as unknown as Octokit;

        const commitLog = yield* getCommitLog(octokit, githubContext);

        expect(commitLog.log).toContain("abc123");
        expect(commitLog.log).toContain("Test Author");
        expect(commitLog.log).toContain("first commit message");
        expect(commitLog.log).toContain("second commit message");
        expect(commitLog.headCommitId).toBe("def456");
        expect(octokit.paginate).toHaveBeenCalledWith(octokit.rest.pulls.listCommits, {
          owner: "test-owner",
          repo: "test-repo",
          pull_number: 42,
          per_page: 100,
        });
      }).pipe(Effect.provide(noGitLayer)),
    );

    it.effect("コミットが無ければheadCommitIdを省く", () =>
      Effect.gen(function* () {
        const octokit = {
          rest: {
            pulls: {
              listCommits: vi.fn(),
            },
          },
          paginate: vi.fn().mockResolvedValue([]),
        } as unknown as Octokit;

        const commitLog = yield* getCommitLog(octokit, githubContext);

        expect(commitLog).toEqual({ log: "" });
      }).pipe(Effect.provide(noGitLayer)),
    );
  });

  describe("ローカル出力モード", () => {
    it.effect("remoteNameがある場合はremoteName/baseBranch...HEADでlogを取得する", () =>
      Effect.gen(function* () {
        const context: LocalOutputContext = {
          output: "local",
          baseBranch: "master",
          remoteName: "origin",
        };
        const calls: { command: string; args: readonly string[] }[] = [];
        const layer = fakeChildProcessSpawner((command, args) => {
          calls.push({ command, args });
          return Effect.succeed("local log");
        });

        const commitLog = yield* getCommitLog({} as Octokit, context).pipe(Effect.provide(layer));

        expect(commitLog).toEqual({ log: "local log" });
        expect(calls).toEqual([
          { command: "git", args: ["log", "--end-of-options", "origin/master...HEAD"] },
        ]);
      }),
    );

    it.effect("remoteNameがない場合はbaseBranch...HEADでlogを取得する", () =>
      Effect.gen(function* () {
        const context: LocalOutputContext = {
          output: "local",
          baseBranch: "master",
        };
        const calls: { command: string; args: readonly string[] }[] = [];
        const layer = fakeChildProcessSpawner((command, args) => {
          calls.push({ command, args });
          return Effect.succeed("");
        });

        yield* getCommitLog({} as Octokit, context).pipe(Effect.provide(layer));

        expect(calls).toEqual([
          { command: "git", args: ["log", "--end-of-options", "master...HEAD"] },
        ]);
      }),
    );
  });
});
