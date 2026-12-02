/**
 * プラグインが一時ファイルを置く作業ディレクトリを、
 * 他のユーザに読まれたり差し替えられたりしないように用意するモジュール。
 *
 * 作業ディレクトリの基点は以下の順に決めます。
 *
 * - Claude Codeのセッションのスクラッチパッドが見つかれば、その中の`coding-agent-work/<pluginName>`。
 *   スクラッチパッドの中はClaude Codeが権限確認なしで読み書きさせてくれます。
 * - OpenCodeのセッションであれば、
 *   OpenCodeが全セッションで共有する一時ディレクトリの中の`coding-agent-work/<pluginName>/<セッションID>`。
 * - それ以外では、
 *   `RUNNER_TEMP`、`XDG_RUNTIME_DIR`、OSの一時ディレクトリのうち最初にあるものの中の`coding-agent-work/<pluginName>`。
 *   `claude -p`の非対話モードにはスクラッチパッドが無いので、ここを通ります。
 */

import { tmpdir } from "node:os";
import process from "node:process";
import { Config, Data, Effect, FileSystem, Option, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";

/** 作業ディレクトリが他者から読み書きできる状態にある場合の失敗。 */
export class UnsafeWorkDirectory extends Data.TaggedError("UnsafeWorkDirectory")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message(): string {
    return (
      `work directory is not private: ${this.path} (${this.reason}). ` +
      "TMPDIR等をユーザ専有のディレクトリに設定して再実行してください。"
    );
  }
}

/** 複数のプラグインやツールが共有する中間のディレクトリの名前。 */
const sharedDirectoryName = "coding-agent-work" as const;

/** group/otherの書き込み権限。 */
const writableByOthers = 0o022 as const;

/** group/otherの全ての権限。 */
const accessibleByOthers = 0o077 as const;

/**
 * セッションIDとして受け付ける文字列の形。
 * パスの1つの要素として使うので、区切り文字や`..`になり得る文字は受け付けません。
 */
const sessionIdPattern = /^[\w-]+$/;

/**
 * セッションIDの環境変数を読みます。
 * 無い場合や、パスの要素として安全に使えない値の場合は`Option.none`を返します。
 */
function sessionIdEnvironment(name: string): Effect.Effect<Option.Option<string>> {
  return Config.NonEmptyString(name).pipe(
    Effect.option,
    Effect.map(Option.filter((id) => sessionIdPattern.test(id))),
  );
}

/**
 * OSの一時ディレクトリ。
 * `os.tmpdir()`も`TMPDIR`を見ますが、
 * テストで差し替えられるように先に`ConfigProvider`から読みます。
 */
const temporaryDirectory: Effect.Effect<string> = Config.NonEmptyString("TMPDIR").pipe(
  Effect.orElseSucceed(() => tmpdir()),
);

/**
 * Claude Codeがセッションごとのディレクトリを置く一時ディレクトリ。
 * `CLAUDE_CODE_TMPDIR`が設定されていればClaude Codeはその下に置きます。
 */
const claudeCodeTemporaryDirectory: Effect.Effect<string> = Config.NonEmptyString(
  "CLAUDE_CODE_TMPDIR",
).pipe(Effect.catch(() => temporaryDirectory));

/**
 * セッションごとの作業ディレクトリを使えない場合の基点。
 * GitHub Actionsのジョブごとの一時ディレクトリ、
 * ユーザ専有の実行時ディレクトリ、
 * OSの一時ディレクトリの順に選びます。
 */
const personalWorkDirectory: Effect.Effect<string> = Config.NonEmptyString("RUNNER_TEMP").pipe(
  Config.orElse(() => Config.NonEmptyString("XDG_RUNTIME_DIR")),
  Effect.catch(() => temporaryDirectory),
);

/**
 * パスがシンボリックリンクではない実ディレクトリで、
 * 所有者が自プロセスであり、
 * `forbiddenMode`に含まれる権限がないことを検証します。
 * 満たさない場合は失敗します。
 */
function verifyOwnedDirectory(
  fs: FileSystem.FileSystem,
  path: string,
  forbiddenMode: number,
): Effect.Effect<void, PlatformError | UnsafeWorkDirectory> {
  return Effect.gen(function* () {
    // `stat`はシンボリックリンクを辿るので、条件を満たすディレクトリを指すリンクを見逃します。
    // リンクを作った者は後からリンク先を変えられるので、リンクそのものを`lstat`で弾きます。
    const info = yield* fs.lstat(path);
    if (info.type !== "Directory") {
      return yield* new UnsafeWorkDirectory({ path, reason: `not a directory: ${info.type}` });
    }
    const processUid = process.getuid?.();
    const ownerUid = Option.getOrUndefined(info.uid);
    if (processUid != null && ownerUid != null && ownerUid !== processUid) {
      return yield* new UnsafeWorkDirectory({
        path,
        reason: `owned by another user: uid ${ownerUid}`,
      });
    }
    if ((info.mode & forbiddenMode) !== 0) {
      return yield* new UnsafeWorkDirectory({
        path,
        reason: `accessible by group/other: mode ${(info.mode & 0o777).toString(8)}`,
      });
    }
  });
}

/**
 * ディレクトリを作成し、他者に差し替えられない状態であることを検証します。
 *
 * `makeDirectory`の`mode: 0o700`は既存ディレクトリには適用されないため、
 * 共有tmp配下で第三者が同名ディレクトリやシンボリックリンクを先回りで作成していると、
 * そのまま書き込んで内容を読まれたり別の場所へ誘導されたりする恐れがあります(CWE-377/CWE-59)。
 * 作成後にシンボリックリンクではない実ディレクトリであること・所有者が自プロセスであること・
 * `forbiddenMode`に含まれる権限がないことを検証し、満たさない場合は失敗します。
 */
function ensureOwnedDirectory(
  fs: FileSystem.FileSystem,
  path: string,
  forbiddenMode: number,
): Effect.Effect<void, PlatformError | UnsafeWorkDirectory> {
  return Effect.gen(function* () {
    yield* fs.makeDirectory(path, { recursive: true, mode: 0o700 });
    yield* verifyOwnedDirectory(fs, path, forbiddenMode);
  });
}

/**
 * `root`の下にプラグインの作業用のベースディレクトリ`coding-agent-work/<pluginName>`を作成し、
 * そのパスを返します。
 *
 * ベースディレクトリだけを検証しても、
 * 中間の`coding-agent-work`を他者が所有していたり書き込めたりすると、
 * 検証した後でベースディレクトリを別のディレクトリに差し替えられます(CWE-367)。
 * そのため中間のディレクトリから順に検証します。
 * 中間のディレクトリは他のツールも使うので、他者からの書き込みだけを禁じます。
 * ベースディレクトリは他者からの読み取りも禁じます。
 */
function ensureSharedWorkDirectory(
  root: string,
  pluginName: string,
): Effect.Effect<string, PlatformError | UnsafeWorkDirectory, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sharedDirectory = path.resolve(root, sharedDirectoryName);
    const baseDirectory = path.join(sharedDirectory, pluginName);
    yield* ensureOwnedDirectory(fs, sharedDirectory, writableByOthers);
    yield* ensureOwnedDirectory(fs, baseDirectory, accessibleByOthers);
    return baseDirectory;
  });
}

/**
 * Claude Codeのセッションのスクラッチパッドを探します。
 *
 * スクラッチパッドのパスを直接指す環境変数は無いので、
 * `<一時ディレクトリ>/claude-<uid>/<プロジェクト>/<セッションID>/scratchpad`をセッションIDで探します。
 * `<プロジェクト>`はセッションを開始したディレクトリから作られる名前ですが、
 * その変換規則やカレントディレクトリには頼りません。
 * `claude -p`の非対話モードなど、スクラッチパッドが無いセッションでは`Option.none`を返します。
 *
 * 見つかった場合は、
 * `claude-<uid>`からスクラッチパッドまでの各ディレクトリが他者に差し替えられない状態であることを検証します。
 */
function findClaudeCodeScratchpad(
  claudeCodeTemporaryDirectory: string,
  sessionId: string,
): Effect.Effect<
  Option.Option<string>,
  PlatformError | UnsafeWorkDirectory,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processUid = process.getuid?.();
    if (processUid == null) {
      return Option.none();
    }
    const claudeCodeDirectory = path.resolve(claudeCodeTemporaryDirectory, `claude-${processUid}`);
    // 無い場合や読めない場合は、スクラッチパッドを使えない環境として扱います。
    const projects = yield* fs
      .readDirectory(claudeCodeDirectory)
      .pipe(Effect.orElseSucceed((): readonly string[] => []));
    const project = yield* Effect.findFirst(projects.toSorted(), (project) =>
      fs
        .exists(path.join(claudeCodeDirectory, project, sessionId, "scratchpad"))
        .pipe(Effect.orElseSucceed(() => false)),
    );
    if (Option.isNone(project)) {
      return Option.none();
    }
    const projectDirectory = path.join(claudeCodeDirectory, project.value);
    const sessionDirectory = path.join(projectDirectory, sessionId);
    const scratchpad = path.join(sessionDirectory, "scratchpad");
    // 上のディレクトリから順に検証して、検証した後の差し替えを防ぎます。
    yield* Effect.forEach(
      [claudeCodeDirectory, projectDirectory, sessionDirectory, scratchpad] as const,
      (directory) => verifyOwnedDirectory(fs, directory, writableByOthers),
      { discard: true },
    );
    return Option.some(scratchpad);
  });
}

/**
 * OpenCodeのセッションの作業ディレクトリ`<一時ディレクトリ>/opencode/coding-agent-work/<pluginName>/<セッションID>`を作成し、
 * そのパスを返します。
 *
 * OpenCodeにはセッションごとの一時ディレクトリが無く、
 * 全セッションで共有する`<一時ディレクトリ>/opencode`だけがあるので、
 * その下をセッションIDで分けます。
 * `<一時ディレクトリ>/opencode`は他のユーザから読める権限で作られるので、
 * 他者からの書き込みを禁じて、その下のディレクトリを差し替えられないようにします。
 */
function ensureOpenCodeWorkDirectory(
  pluginName: string,
  sessionId: string,
): Effect.Effect<string, PlatformError | UnsafeWorkDirectory, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const openCodeDirectory = path.resolve(yield* temporaryDirectory, "opencode");
    yield* ensureOwnedDirectory(fs, openCodeDirectory, writableByOthers);
    const baseDirectory = yield* ensureSharedWorkDirectory(openCodeDirectory, pluginName);
    const sessionDirectory = path.join(baseDirectory, sessionId);
    yield* ensureOwnedDirectory(fs, sessionDirectory, accessibleByOthers);
    return sessionDirectory;
  });
}

/**
 * プラグインの作業用のベースディレクトリを作成し、そのパスを返します。
 * 基点の決め方はモジュールの説明の通りです。
 *
 * 呼び出し側はこの下に`makeTempDirectory`で呼び出しごとのディレクトリを作ってください。
 */
export function ensurePluginWorkDirectory(
  pluginName: string,
): Effect.Effect<string, PlatformError | UnsafeWorkDirectory, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const claudeCodeSessionId = yield* sessionIdEnvironment("CLAUDE_CODE_SESSION_ID");
    if (Option.isSome(claudeCodeSessionId)) {
      const scratchpad = yield* findClaudeCodeScratchpad(
        yield* claudeCodeTemporaryDirectory,
        claudeCodeSessionId.value,
      );
      if (Option.isSome(scratchpad)) {
        return yield* ensureSharedWorkDirectory(scratchpad.value, pluginName);
      }
    }
    const openCodeSessionId = yield* sessionIdEnvironment("OPENCODE_SESSION_ID");
    if (Option.isSome(openCodeSessionId)) {
      return yield* ensureOpenCodeWorkDirectory(pluginName, openCodeSessionId.value);
    }
    return yield* ensureSharedWorkDirectory(yield* personalWorkDirectory, pluginName);
  });
}
