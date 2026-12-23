import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { showEditmsg } from "../show-editmsg";

/**
 * 表示対象のメッセージファイル。
 */
const messagePath = Argument.File("EDITMSG", { mustExist: true });

/**
 * コマンド処理の本体。
 */
const command = Command.make("show-editmsg", { messagePath }, ({ messagePath }) =>
  showEditmsg(messagePath),
);

/**
 * メタデータを含んだコマンド全体。
 */
const cli = Command.run(command, {
  version: "0.0.0", // あくまで内部プログラムでありバージョンはプラグイン側にあるのでダミー。
});

function main(): void {
  NodeRuntime.runMain(cli.pipe(Effect.provide(NodeServices.layer)));
}

main();
