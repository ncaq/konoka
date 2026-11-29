import { tmpdir } from "node:os";
import { FileSystem, type Path, Config, Effect } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ensurePluginWorkDirectory, type UnsafeWorkDirectory } from "./work-directory";

const pluginName = "commit" as const;

/**
 * ISO 8601風のtimestampでディレクトリ名などに使えそうな文字列を生成します。
 */
export function timestamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `${date}T${time}`;
}

/**
 * 一時作業ディレクトリのベースパスを取得します。
 * 環境変数`XDG_RUNTIME_DIR`が設定されていればその値を、
 * そうでなければOSの一時ディレクトリを返します。
 */
const personalWorkDir: Effect.Effect<string> = Config.NonEmptyString("XDG_RUNTIME_DIR").pipe(
  Effect.orElseSucceed(() => tmpdir()),
);

/**
 * commitプラグインが使えそうな一時作業ディレクトリを生成してそのパスを返します。
 *
 * `XDG_RUNTIME_DIR`が無い環境では他のユーザと共有する一時ディレクトリの下に作るので、
 * 親のディレクトリが他のユーザに差し替えられない状態であることを検証してから作ります。
 */
export const createWorkdirPath: Effect.Effect<
  string,
  PlatformError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* ensurePluginWorkDirectory(yield* personalWorkDir, pluginName);
  return yield* fs.makeTempDirectory({ directory: base, prefix: `${timestamp()}-` });
});
