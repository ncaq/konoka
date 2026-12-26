/**
 * PRを作成するCLIエントリポイント。
 * `PULLREQ_EDITMSG`からタイトルと本文を読み、GitHub APIでPRを作成して、
 * 続けてアサインとラベルを設定します。
 */

import process from "node:process";
import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Console, Effect, Exit, FileSystem } from "effect";
import { Command } from "effect/cli";
import { createOctokitClient } from "../client";
import {
  createPullRequest,
  formatCreatePullRequest,
  pullRequestApiFromOctokit,
} from "../create-pull-request";
import {
  assigneeFlag,
  baseFlag,
  draftFlag,
  editmsgArgument,
  headFlag,
  labelFlag,
  ownerFlag,
  repoFlag,
} from "../create-pull-request-params";
import { parsePullRequestMessage } from "../pull-request-message";

const command = Command.make(
  "create-pull-request",
  {
    owner: ownerFlag,
    repo: repoFlag,
    head: headFlag,
    base: baseFlag,
    draft: draftFlag,
    assignees: assigneeFlag,
    labels: labelFlag,
    editmsg: editmsgArgument,
  },
  ({ editmsg, ...flags }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const message = yield* parsePullRequestMessage(yield* fs.readFileString(editmsg));
      const octokit = yield* createOctokitClient();
      const result = yield* createPullRequest(pullRequestApiFromOctokit(octokit), {
        ...flags,
        ...message,
      });
      yield* Effect.sync(() => {
        process.stdout.write(formatCreatePullRequest(result));
      });
      if (result.metadata.status === "failed") {
        yield* Console.error(`Failed to set assignees and labels: ${result.metadata.reason}`);
      }
    }).pipe(
      // 全ての型付きエラーは`.message`に必要な情報を畳み込んでいるので、
      // ここでstderrに出して、後段の`disableErrorReporting`でEffectの冗長ログを抑制します。
      Effect.tapError((err) => Console.error(err.message)),
    ),
);

const cli = Command.run(command, {
  version: "0.0.0",
});

NodeRuntime.runMain(cli.pipe(Effect.provide(NodeServices.layer)), {
  disableErrorReporting: true,
  teardown: (exit, onExit) => onExit(Exit.isSuccess(exit) ? 0 : 1),
});
