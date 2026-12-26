/**
 * ファイルをテキストエディタで開くためのコマンドを構築するモジュール。
 *
 * このファイルは同じ内容を複数のプラグインに置いています。
 * プラグインはそれぞれ単独でインストールされるので、プラグインの外のファイルを参照できないためです。
 * 内容がずれると`flake.nix`の`duplicated-files-sync`チェックが失敗します。
 */

import { Config, Effect } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess } from "effect/process";

/**
 * 環境変数`EDITOR`が未設定または空のときに使うデフォルトのエディタコマンドです。
 */
export const defaultEditor = "emacsclient --reuse-frame --alternate-editor=emacs" as const;

/**
 * 環境変数`EDITOR`の値を取得し、
 * 未設定または空文字列の場合は`defaultEditor`を返します。
 *
 * `EDITOR`はユーザが設定するものなので信頼できる文字列として扱います。
 * シェルが解釈するコマンド文字列としてそのまま`sh -c`に渡される前提です。
 */
export const editorCommand: Effect.Effect<string> = Config.NonEmptyString("EDITOR").pipe(
  Effect.orElseSucceed(() => defaultEditor),
);

/**
 * `EDITOR`コマンド文字列とファイルパスから、
 * `sh -c`経由で起動するための`argv`を生成します。
 *
 * gitやsudoeditと同じく、
 * `EDITOR`はシェルが解釈するコマンド文字列として扱います。
 * 実行ファイルパスにスペースがある場合はユーザがクオートで対処します。
 * ファイルパスは`"$@"`経由の位置引数として渡し、
 * シェル側での再解釈を避けます。
 */
export function buildEditorInvocation(
  editor: string,
  file: string,
): readonly ["sh", "-c", string, "konoka-editor", string] {
  return [
    "sh",
    "-c",
    `${editor} "$@"`,
    // `sh -c <script> <argv0> <argv1>...`の引数列で、
    // `<argv0>`はスクリプト内の`$0`に入ります。
    // シェルがエラーメッセージを出す際の名乗りに使われるので、ここを`konoka-editor`にしておくと、
    // `konoka-editor: <editor>: not found`のように出所の追跡しやすい表示になります。
    "konoka-editor",
    file,
  ];
}

/**
 * 引数のファイルをテキストエディタで開くためのコマンドを構築して返します。
 */
export function getEditor(
  editmsgPath: string,
): Effect.Effect<ChildProcess.StandardCommand, PlatformError> {
  return Effect.gen(function* () {
    const editor = yield* editorCommand;
    const [executable, ...args] = buildEditorInvocation(editor, editmsgPath);
    const cmd = ChildProcess.make(executable, args, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return cmd;
  });
}
