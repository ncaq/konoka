/**
 * `create-pull-request`のフラグと引数の定義。
 * `bin/`から切り出すことで、パース挙動をテストから検証できるようにしています。
 */

import { Argument, Flag } from "effect/cli";

export const ownerFlag = Flag.String("owner").pipe(
  Flag.withDescription("PR先のリポジトリのowner。"),
);

export const repoFlag = Flag.String("repo").pipe(Flag.withDescription("PR先のリポジトリの名前。"));

export const headFlag = Flag.String("head").pipe(
  Flag.withDescription("PRのheadブランチ。forkからのPRでは`<owner>:<branch>`の形で指定します。"),
);

export const baseFlag = Flag.String("base").pipe(Flag.withDescription("PRのbaseブランチ。"));

/**
 * draftとして作成するフラグ。
 * v4の`Flag.Boolean`は省略すると必須扱いになるため、省略時は`false`にします。
 */
export const draftFlag = Flag.Boolean("draft").pipe(
  Flag.withDescription("draftのPRとして作成します。"),
  Flag.withDefault(false),
);

export const assigneeFlag = Flag.String("assignee").pipe(
  Flag.withDescription("アサインするユーザのlogin。複数回指定できます。"),
  Flag.atLeast(0),
);

export const labelFlag = Flag.String("label").pipe(
  Flag.withDescription("付与するラベルの名前。複数回指定できます。"),
  Flag.atLeast(0),
);

export const editmsgArgument = Argument.File("editmsg", { mustExist: true }).pipe(
  Argument.withDescription(
    "タイトルと本文を書いた`PULLREQ_EDITMSG`のパス。1行目がタイトルで、空行を挟んだ残りが本文です。",
  ),
);
