/**
 * PRを作成して、アサインとラベルを設定するモジュール。
 */

import { Data, Effect } from "effect";
import { type Octokit, RequestError } from "octokit";

/** `octokit.rest.pulls.create`に渡すパラメータ型。 */
export type CreatePullParams = NonNullable<Parameters<Octokit["rest"]["pulls"]["create"]>[0]>;

/** `octokit.rest.issues.update`に渡すパラメータ型。 */
export type UpdateIssueParams = NonNullable<Parameters<Octokit["rest"]["issues"]["update"]>[0]>;

/**
 * PRの作成に使うGitHub APIの呼び出し。
 * Octokitのうち必要な部分だけを切り出して、テストで差し替えられるようにしています。
 */
export interface PullRequestApi {
  readonly createPull: (
    params: CreatePullParams,
  ) => Promise<{ readonly number: number; readonly html_url: string }>;
  readonly updateIssue: (params: UpdateIssueParams) => Promise<void>;
}

/** Octokitのクライアントから`PullRequestApi`を作ります。 */
export function pullRequestApiFromOctokit(octokit: Octokit): PullRequestApi {
  return {
    createPull: async (params) => (await octokit.rest.pulls.create(params)).data,
    updateIssue: async (params) => {
      await octokit.rest.issues.update(params);
    },
  };
}

export interface CreatePullRequestInput {
  readonly owner: string;
  readonly repo: string;
  /** forkからのPRでは`<owner>:<branch>`の形です。 */
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft: boolean;
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
}

/**
 * アサインとラベルの設定の結果。
 * `skipped`は設定するものが無かったこと、
 * `failed`はPRは作成できたが設定に失敗したことを表します。
 */
export type MetadataResult =
  | { readonly status: "set" }
  | { readonly status: "skipped" }
  | { readonly status: "failed"; readonly reason: string };

export interface CreatePullRequestResult {
  readonly number: number;
  readonly url: string;
  /** maintainerによるブランチの修正を許可して作成できたか。 */
  readonly maintainerCanModify: boolean;
  readonly metadata: MetadataResult;
}

/** PRの作成に失敗したことを表します。 */
export class PullRequestCreationError extends Data.TaggedError("PullRequestCreationError")<{
  readonly cause: unknown;
}> {
  override get message(): string {
    return `Failed to create the pull request: ${describeCause(this.cause)}`;
  }
}

/**
 * APIの失敗を人間が読める文字列にします。
 * GitHubは検証エラーの理由を応答の`errors`に入れるので、
 * 「既にPRがある」のような理由が分かるように、応答の内容も含めます。
 */
export function describeCause(cause: unknown): string {
  if (cause instanceof RequestError) {
    const data = cause.response?.data;
    return data == null
      ? `${cause.message} (HTTP ${cause.status})`
      : `${cause.message} (HTTP ${cause.status})\n${JSON.stringify(data)}`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/** HTTP 422 Unprocessable Entity。GitHubがリクエストの内容を検証して拒否したことを表します。 */
function isValidationFailure(cause: unknown): boolean {
  return cause instanceof RequestError && cause.status === 422;
}

/**
 * PRを作成します。
 *
 * forkからのPRでもmaintainerがブランチを直接修正できるように、
 * まず`maintainer_can_modify`を有効にして作成を試みます。
 * organizationが所有するforkからのPRなどでは、この指定が原因で検証に失敗するので、
 * 検証に失敗した場合は指定を外して作成し直します。
 * 検証の失敗が他の原因だった場合は、作成し直しても同じ理由で失敗し、その失敗を報告します。
 * `draft`は、通常のPRをdraftに対応していないリポジトリでも作れるように、有効な場合だけ渡します。
 */
function createPull(
  api: PullRequestApi,
  input: CreatePullRequestInput,
): Effect.Effect<
  { readonly number: number; readonly url: string; readonly maintainerCanModify: boolean },
  PullRequestCreationError
> {
  const params = {
    owner: input.owner,
    repo: input.repo,
    head: input.head,
    base: input.base,
    title: input.title,
    body: input.body,
    ...(input.draft ? { draft: true } : {}),
  } satisfies CreatePullParams;
  const attempt = (
    maintainerCanModify: boolean,
  ): Effect.Effect<
    { readonly number: number; readonly url: string; readonly maintainerCanModify: boolean },
    unknown
  > =>
    Effect.tryPromise({
      try: () =>
        api.createPull(maintainerCanModify ? { ...params, maintainer_can_modify: true } : params),
      catch: (cause) => cause,
    }).pipe(
      Effect.map((pull) => ({ number: pull.number, url: pull.html_url, maintainerCanModify })),
    );
  return attempt(true).pipe(
    Effect.catchIf(isValidationFailure, () => attempt(false)),
    Effect.mapError((cause) => new PullRequestCreationError({ cause })),
  );
}

/**
 * 作成したPRにアサインとラベルを設定します。
 *
 * 他人のリポジトリへのPRなどでは権限が足りずに失敗することがありますが、
 * PRは作成済みなので、失敗させずに結果として返します。
 * 失敗させると、呼び出し側がPRを作成できなかったと誤解して作成し直す恐れがあるためです。
 */
function setMetadata(
  api: PullRequestApi,
  input: CreatePullRequestInput,
  issueNumber: number,
): Effect.Effect<MetadataResult> {
  if (input.assignees.length === 0 && input.labels.length === 0) {
    return Effect.succeed({ status: "skipped" });
  }
  return Effect.tryPromise({
    try: () =>
      api.updateIssue({
        owner: input.owner,
        repo: input.repo,
        issue_number: issueNumber,
        // 空の配列を渡すと既存の値を消す指定になるので、設定するものがある項目だけ渡します。
        ...(input.assignees.length === 0 ? {} : { assignees: [...input.assignees] }),
        ...(input.labels.length === 0 ? {} : { labels: [...input.labels] }),
      }),
    catch: (cause) => cause,
  }).pipe(
    Effect.as<MetadataResult>({ status: "set" }),
    Effect.catch((cause) =>
      Effect.succeed<MetadataResult>({ status: "failed", reason: describeCause(cause) }),
    ),
  );
}

/**
 * PRを作成し、続けてアサインとラベルを設定します。
 *
 * PRを作成するAPIはアサインとラベルを同時に設定できないので、
 * 作成の直後に別のAPIで設定します。
 * 付いていない時間を短くするために、間に他の処理を挟みません。
 */
export function createPullRequest(
  api: PullRequestApi,
  input: CreatePullRequestInput,
): Effect.Effect<CreatePullRequestResult, PullRequestCreationError> {
  return Effect.gen(function* () {
    const pull = yield* createPull(api, input);
    const metadata = yield* setMetadata(api, input, pull.number);
    return { ...pull, metadata };
  });
}

/** 結果を`key=value`の形で1行ずつ出力する文字列にします。 */
export function formatCreatePullRequest(result: CreatePullRequestResult): string {
  return [
    `number=${String(result.number)}`,
    `url=${result.url}`,
    `maintainer_can_modify=${String(result.maintainerCanModify)}`,
    `metadata=${result.metadata.status}`,
    "",
  ].join("\n");
}
