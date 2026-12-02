/**
 * 要約と全文の記録を1つのMarkdownにまとめて出力先へ書き出すCLIエントリポイント。
 * 標準出力には書き出したファイルの絶対パスだけを出力します。
 */

import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { summaryPathArgument, transcriptPathArgument } from "../cli-params";
import { writeSessionSummary } from "../write-summary";

const command = Command.make(
  "session-summary-write",
  { summaryPath: summaryPathArgument, transcriptPath: transcriptPathArgument },
  ({ summaryPath, transcriptPath }) =>
    writeSessionSummary(summaryPath, transcriptPath).pipe(
      Effect.flatMap((outputPath) => Console.log(outputPath)),
    ),
);

const cli = Command.run(command, {
  version: "0.0.0", // あくまで内部プログラムでありバージョンはプラグイン側にあるのでダミー。
});

cli.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
