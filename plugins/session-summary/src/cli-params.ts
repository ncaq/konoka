/**
 * CLIエントリポイントの引数とフラグの定義。
 * `bin/`から切り出すことで、パース挙動をテストから検証できるようにしています。
 */

import { Argument, Flag } from "effect/cli";

/** 対象のセッションID。省略可能で、省略時は`Option.none`になります。 */
export const sessionIdArgument = Argument.String("session-id").pipe(
  Argument.withDescription(
    "対象のセッションID。省略時や空の場合は環境変数`CLAUDE_CODE_SESSION_ID`を使います。",
  ),
  Argument.optional,
);

/** transcriptのファイルのパス。省略可能で、省略時は`Option.none`になります。 */
export const transcriptFlag = Flag.File("transcript", { mustExist: true }).pipe(
  Flag.withDescription(
    "transcriptのファイルのパス。指定するとセッションIDから探さずにこのファイルを使います。",
  ),
  Flag.optional,
);

/** Claudeが書いた要約のファイルのパス。 */
export const summaryPathArgument = Argument.File("summary-path", { mustExist: true }).pipe(
  Argument.withDescription("Claudeが書いた要約のファイルのパス。"),
);

/** `session-summary-prepare`が書き出した全文の記録のファイルのパス。 */
export const transcriptPathArgument = Argument.File("transcript-path", { mustExist: true }).pipe(
  Argument.withDescription("session-summary-prepareが書き出した全文の記録のファイルのパス。"),
);
