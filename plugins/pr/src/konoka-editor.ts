import { Data, Effect } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { type ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process";
import { getEditor } from "./get-editor";

export class EditorFailedError extends Data.TaggedError("EditorFailedError")<{
  readonly editor: ChildProcess.StandardCommand;
  readonly exitCode: number;
}> {
  override get message(): string {
    // 引数には`Redacted`が混ざり得るので、表示用に整形してくれる`CommandLine.display`に任せます。
    const command = CommandLine.display([this.editor.command, ...this.editor.args]);
    return `Editor command "${command}" failed with exit code ${this.exitCode}.`;
  }
}

/**
 * コマンドを推定して起動して編集を行います。
 */
export function konokaEdit(
  editmsgArg: string,
): Effect.Effect<void, PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const editor = yield* getEditor(editmsgArg);
    const exitCode = yield* spawner.exitCode(editor); // テキストエディタが実際に起動します。
    if (exitCode !== 0) {
      return yield* Effect.die(new EditorFailedError({ editor, exitCode }));
    }
  });
}
