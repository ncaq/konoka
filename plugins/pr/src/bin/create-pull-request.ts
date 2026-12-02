/**
 * PRを作成して、アサインとラベルを設定するCLIエントリポイント。
 * タイトルと本文は`PULLREQ_EDITMSG`から読み込み、
 * 結果をJSONで標準出力に書き出します。
 */

import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Console, Effect, Exit, FileSystem } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { createOctokitClient } from "../client";
import { createPullRequest, selfAssignee } from "../create-pull-request";
import { parsePullRequestMessage } from "../pull-request-message";

const owner = Flag.String("owner").pipe(Flag.withDescription("PR先のリポジトリのowner。"));

const repo = Flag.String("repo").pipe(Flag.withDescription("PR先のリポジトリの名前。"));

const head = Flag.String("head").pipe(
  Flag.withDescription("PRのheadのブランチ。forkからのPRでは`<owner>:<branch>`の形です。"),
);

const base = Flag.String("base").pipe(Flag.withDescription("PRのbaseのブランチ。"));

const assignee = Flag.String("assignee").pipe(
  Flag.atLeast(0),
  Flag.withDescription(
    `アサインするユーザのlogin。繰り返して複数指定できます。\`${selfAssignee}\`は認証済みのユーザです。`,
  ),
);

const label = Flag.String("label").pipe(
  Flag.atLeast(0),
  Flag.withDescription("付与するラベル。繰り返して複数指定できます。"),
);

const draft = Flag.Boolean("draft").pipe(
  Flag.withDescription("draftのPRとして作成します。"),
  Flag.withDefault(false),
);

const pullreqEditmsg = Argument.File("PULLREQ_EDITMSG", { mustExist: true }).pipe(
  Argument.withDescription("1行目がタイトル、空行を挟んで本文のファイル。"),
);

const command = Command.make(
  "create-pull-request",
  { owner, repo, head, base, assignee, label, draft, pullreqEditmsg },
  (args) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { title, body } = yield* parsePullRequestMessage(
        yield* fs.readFileString(args.pullreqEditmsg),
      );
      const octokit = yield* createOctokitClient();
      const result = yield* createPullRequest(octokit, {
        owner: args.owner,
        repo: args.repo,
        head: args.head,
        base: args.base,
        title,
        body,
        draft: args.draft,
        assignees: args.assignee,
        labels: args.label,
      });
      yield* Console.log(JSON.stringify(result, null, 2));
    }).pipe(
      // 型付きエラーは`.message`に必要な情報を畳み込んでいるので、
      // ここでstderrに出して、後段の`disableErrorReporting`でEffectの冗長ログを抑制します。
      Effect.tapError((error) => Console.error(error.message)),
    ),
);

const cli = Command.run(command, {
  version: "0.0.0", // あくまで内部プログラムでありバージョンはプラグイン側にあるのでダミー。
});

NodeRuntime.runMain(cli.pipe(Effect.provide(NodeServices.layer)), {
  disableErrorReporting: true,
  teardown: (exit, onExit) => onExit(Exit.isSuccess(exit) ? 0 : 1),
});
