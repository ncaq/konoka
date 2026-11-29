/**
 * CLIエントリポイントで共有するフラグと引数の定義。
 * `bin/`から切り出すことで、パース挙動をテストから検証できるようにしています。
 */

import { Argument, Flag } from "effect/cli";

/**
 * 投稿を伴わないdry-runモードのフラグ。
 * v4の`Flag.Boolean`は省略すると必須扱いになるため、省略時は`false`にします。
 */
export const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription(
    "投稿せずに、組み立て済みのcreateReviewパラメータをJSON出力します。スキーマ検証とメタデータフッター生成は実行されます。",
  ),
  Flag.withDefault(false),
);

/**
 * get-review-infoが書き出した`changeset.patch`のパス。
 * インラインコメントの行番号が差分のhunkに含まれるかを投稿前に検証するために使います。
 * get-review-infoが差分を取得できなかった場合は渡すファイルが無いので省略できます。
 * 省略時に検証を黙って飛ばすと行番号の誤りがAPIで拒否される問題が再発するため、
 * 省略した場合はインラインコメントを受け付けません。
 */
export const patchFlag = Flag.File("patch", { mustExist: true }).pipe(
  Flag.withDescription(
    "get-review-infoが返した`patch`(changeset.patch)のパス。" +
      "インラインコメントのpath/line/startLine/sideがこの差分のhunkに含まれるか検証します。" +
      "パスJSONに`patch`が無い場合だけ省略でき、その場合はインラインコメントを付けられません。",
  ),
  Flag.optional,
);

/** 対象PRのURL。省略可能で、省略時は`Option.none`になります。 */
export const prUrlArgument = Argument.String("pr-url").pipe(
  Argument.withDescription(
    "対象PRのURL。省略時はカレントブランチからローカルコンテキストを推定します。",
  ),
  Argument.optional,
);
