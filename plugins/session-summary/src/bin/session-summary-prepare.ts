/**
 * 現在のセッションのtranscriptを全文の記録のMarkdownに変換して作業ディレクトリへ書き出すCLIエントリポイント。
 * 標準出力には、全文の記録と要約のファイルのパスをJSONで1行だけ出力します。
 * SKILL.mdの埋め込みコマンドとして使用します。
 */

import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { sessionIdArgument, transcriptFlag } from "../cli-params";
import { prepareSessionSummary } from "../prepare";

const command = Command.make(
  "session-summary-prepare",
  { sessionId: sessionIdArgument, transcript: transcriptFlag },
  ({ sessionId, transcript }) =>
    prepareSessionSummary({ sessionId, transcript }).pipe(
      Effect.flatMap((result) => Console.log(JSON.stringify(result))),
    ),
);

const cli = Command.run(command, {
  version: "0.0.0", // あくまで内部プログラムでありバージョンはプラグイン側にあるのでダミー。
});

cli.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
