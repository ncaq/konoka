import { FileSystem, type Path, Effect } from "effect";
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
 * commitプラグインが使えそうな一時作業ディレクトリを生成してそのパスを返します。
 *
 * ベースディレクトリの場所は`ensurePluginWorkDirectory`が決めます。
 * 他のユーザと共有する一時ディレクトリの下に作る場合もあるので、
 * 親のディレクトリが他のユーザに差し替えられない状態であることを検証してから作ります。
 */
export const createWorkdirPath: Effect.Effect<
  string,
  PlatformError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* ensurePluginWorkDirectory(pluginName);
  return yield* fs.makeTempDirectory({ directory: base, prefix: `${timestamp()}-` });
});
