/**
 * Gitリモートからリポジトリ情報を取得するモジュール。
 */

import { Data, Effect, Option } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import gitUrlParse from "git-url-parse";
import { type EnvVarInvalidUrl, getClientWebHost } from "./client";

/**
 * リモートリポジトリの情報。
 * リモート名、所有者、リポジトリ名を含みます。
 */
export interface RemoteRepo {
  /** gitのリモート名。通常はoriginですが他の名前の場合もあります。 */
  readonly remoteName: string;
  readonly owner: string;
  readonly repo: string;
}

/** gitリモートが1つも設定されていない場合の失敗。 */
export class NoGitRemotes extends Data.TaggedError("NoGitRemotes") {}

/** リモートURLを接続先のGitHubのリポジトリとして解釈できない場合の失敗。 */
export class RemoteUrlParseError extends Data.TaggedError("RemoteUrlParseError")<{
  readonly url: string;
}> {}

/**
 * URLに書かれたホストへそのまま接続するプロトコル。
 * SSHはsshの設定でホストに別名を付けられるため、
 * URLのホストが実際の接続先と一致するとは限らないので含めません。
 */
const directHostProtocolSet: ReadonlySet<string> = new Set(["git", "https"]);

/**
 * 現在のブランチのupstream設定からリモート名を取得します。
 * upstreamが設定されていない場合はgit remoteの先頭を使います。
 */
export function getRemoteName(): Effect.Effect<
  string,
  Error | NoGitRemotes,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // 現在のブランチのupstreamからリモート名を取得します。
    // 例: @{upstream}が"origin/main"ならリモート名は"origin"です。
    // `ChildProcessSpawner.string`は終了コードを検査しないため、
    // upstream未設定時の`git rev-parse`非ゼロ終了は空出力となり`Option.none`経由でgit remoteへフォールバックします。
    // 起動失敗などの`PlatformError`も区別せず`Effect.catch`で同じくフォールバックします。
    const fromUpstream = yield* spawner
      .string(
        ChildProcess.make("git", [
          "rev-parse",
          "--abbrev-ref",
          "--symbolic-full-name",
          "@{upstream}",
        ]),
      )
      .pipe(
        Effect.map((stdout) => {
          const upstream = stdout.trim();
          const separatorIndex = upstream.indexOf("/");
          return separatorIndex > 0
            ? Option.some(upstream.slice(0, separatorIndex))
            : Option.none<string>();
        }),
        Effect.catch(() => Effect.succeed(Option.none<string>())),
      );
    if (Option.isSome(fromUpstream)) {
      return fromUpstream.value;
    }
    const remoteListOutput = yield* spawner.string(ChildProcess.make("git", ["remote"]));
    const firstRemote = remoteListOutput.trim().split("\n")[0];
    if (firstRemote == null || firstRemote === "") {
      return yield* new NoGitRemotes();
    }
    return firstRemote;
  });
}

/**
 * 現在のブランチに関連するリモートのリポジトリ情報を取得します。
 * リモートが未設定なら`NoGitRemotes`で失敗します。
 * ローカルのパスや`file://`のURLのようにURLが解釈できない場合や、
 * 平文の`http://`のURLの場合や、
 * URLのホストがクライアントの向き先のホストと一致しない場合は`RemoteUrlParseError`で失敗します。
 * クライアントの向き先を決める環境変数がURLとして不正なら`EnvVarInvalidUrl`で失敗します。
 * 解決済みのリモート名を`knownRemoteName`で渡すと、
 * `getRemoteName`の再実行によるgit呼び出しを省略できます。
 */
export function getRemoteRepo(
  knownRemoteName?: string,
): Effect.Effect<
  RemoteRepo,
  Error | NoGitRemotes | RemoteUrlParseError | EnvVarInvalidUrl,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const remoteName = knownRemoteName ?? (yield* getRemoteName());
    const remoteUrlOutput = yield* spawner.string(
      ChildProcess.make("git", ["remote", "get-url", remoteName]),
    );
    const url = remoteUrlOutput.trim();
    // `gitUrlParse`はローカルのパスなどを解釈できない場合に例外を投げるので、
    // 欠陥として扱われないように型付きの失敗に変換します。
    const parsed = yield* Effect.try({
      try: () => gitUrlParse(url),
      catch: () => new RemoteUrlParseError({ url }),
    });
    // `file://`のURLはパスの区切りからowner/nameが取れてしまいますが、
    // GitHubのリポジトリではなくローカルのリポジトリを指しています。
    if (parsed.owner === "" || parsed.name === "" || parsed.protocol === "file") {
      return yield* new RemoteUrlParseError({ url });
    }
    // 平文のHTTPは通信を盗聴も改竄もできるので、
    // ホストがクライアントの向き先と一致していても意図的に受け付けません。
    if (parsed.protocol === "http") {
      return yield* new RemoteUrlParseError({ url });
    }
    // GitHub以外のホストのURLをそのまま使うと、
    // クライアントの向き先のGitHubの同名のリポジトリを誤って対象にしてしまいます。
    if (directHostProtocolSet.has(parsed.protocol)) {
      const clientHost = yield* getClientWebHost();
      if (parsed.resource.toLowerCase() !== clientHost.toLowerCase()) {
        return yield* new RemoteUrlParseError({ url });
      }
    }
    return { remoteName, owner: parsed.owner, repo: parsed.name };
  });
}
