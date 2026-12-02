/**
 * GitHub APIでPRを作成し、続けてアサインとラベルを設定するモジュール。
 *
 * PRを作成するAPIはアサインとラベルを同時に設定できないので、
 * 作成の直後にissueの更新APIで設定します。
 * 作成した後に失敗するとPRを作り直せないので、
 * 作成の前に確かめられることは全て確かめてから作成します。
 */

import { Data, Effect } from "effect";
import { type Octokit, RequestError } from "octokit";

export interface CreatePullRequestInput {
  readonly owner: string;
  readonly repo: string;
  /** forkからのPRでは`<owner>:<branch>`の形です。 */
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft: boolean;
  /** アサインするユーザのlogin。`@me`は認証済みのユーザに解決します。 */
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
}

export interface CreatePullRequestResult {
  readonly number: number;
  readonly url: string;
  /** maintainerがheadのブランチを修正できる設定で作成できたか。 */
  readonly maintainerCanModify: boolean;
  /** 実際にアサインされたユーザのlogin。 */
  readonly assignees: readonly string[];
  /** 実際に付与されたラベル。 */
  readonly labels: readonly string[];
  /** PRは作成できたが、要求の通りにはならなかったことの説明。 */
  readonly warnings: readonly string[];
}

/** 認証済みのユーザ自身を表すアサインの指定。GitHub CLIの`--assignee @me`に合わせています。 */
export const selfAssignee = "@me" as const;

/** GitHub APIの呼び出しが失敗したことを表します。 */
export class GitHubApiError extends Data.TaggedError("GitHubApiError")<{
  readonly operation: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    const detail = this.cause instanceof Error ? this.cause.message : String(this.cause);
    return `Failed to ${this.operation}: ${detail}`;
  }
}

/** リポジトリに定義されていないラベルが指定されたことを表します。 */
export class UnknownLabelsError extends Data.TaggedError("UnknownLabelsError")<{
  readonly owner: string;
  readonly repo: string;
  readonly labels: readonly string[];
}> {
  override get message(): string {
    const labels = this.labels.map((label) => JSON.stringify(label)).join(", ");
    return [
      `Labels not defined in ${this.owner}/${this.repo}: ${labels}.`,
      "Choose labels from the repository's label list.",
      "The pull request was not created.",
    ].join(" ");
  }
}

function callGitHub<A>(operation: string, f: () => Promise<A>): Effect.Effect<A, GitHubApiError> {
  return Effect.tryPromise({
    try: f,
    catch: (cause) => new GitHubApiError({ operation, cause }),
  });
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

/** `requested`のうち`actual`に含まれないものを、大文字小文字を区別せずに返します。 */
function missingFrom(requested: readonly string[], actual: readonly string[]): readonly string[] {
  const actualSet = new Set(actual.map((value) => value.toLowerCase()));
  return requested.filter((value) => !actualSet.has(value.toLowerCase()));
}

/**
 * アサインの指定の`@me`を認証済みのユーザのloginに置き換えます。
 * `@me`が無ければAPIを呼びません。
 */
export function resolveAssignees(
  octokit: Octokit,
  assignees: readonly string[],
): Effect.Effect<readonly string[], GitHubApiError> {
  if (!assignees.includes(selfAssignee)) {
    return Effect.succeed(unique(assignees));
  }
  return callGitHub("get the authenticated user", () => octokit.rest.users.getAuthenticated()).pipe(
    Effect.map((response) =>
      unique(
        assignees.map((assignee) => (assignee === selfAssignee ? response.data.login : assignee)),
      ),
    ),
  );
}

/**
 * ラベルが全てリポジトリに定義されていることを確かめます。
 *
 * 定義されていないラベルの扱いをissueの更新APIの挙動に任せずに、
 * PRを作成する前に一覧と突き合わせて弾きます。
 * PRを作成した後で気付いても、作り直せないためです。
 * ラベルの名前は`gh label list`の出力からそのまま選ぶ前提なので、完全一致で比べます。
 */
export function validateLabels(
  octokit: Octokit,
  owner: string,
  repo: string,
  labels: readonly string[],
): Effect.Effect<void, GitHubApiError | UnknownLabelsError> {
  if (labels.length === 0) {
    return Effect.void;
  }
  return Effect.gen(function* () {
    const defined = yield* callGitHub("list labels", () =>
      octokit.paginate(octokit.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 }),
    );
    const names = new Set(defined.map((label) => label.name));
    const unknown = labels.filter((label) => !names.has(label));
    if (unknown.length > 0) {
      return yield* new UnknownLabelsError({ owner, repo, labels: unknown });
    }
  });
}

/**
 * `createPull`が受け取るPRの内容。
 * `maintainer_can_modify`は`createPull`が決めるので含めません。
 */
interface CreatePullParameters {
  readonly owner: string;
  readonly repo: string;
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: true;
}

interface CreatedPull {
  readonly number: number;
  readonly url: string;
  readonly maintainerCanModify: boolean;
  readonly warnings: readonly string[];
}

/**
 * PRを作成します。
 *
 * forkからのPRでもmaintainerがブランチを直接修正できるように、
 * `maintainer_can_modify`を有効にして作成します。
 * organizationが所有するforkからのPRなどでは`maintainer_can_modify`を有効にできず、
 * 422 Unprocessable Entityで失敗するので、
 * 422で失敗した場合は`maintainer_can_modify`を省いて1回だけ作成し直します。
 * 422は既に同じheadのPRがある場合などにも返りますが、
 * その場合は作成し直しても同じ理由で失敗するだけなので、区別せずに作成し直します。
 */
export function createPull(
  octokit: Octokit,
  parameters: CreatePullParameters,
): Effect.Effect<CreatedPull, GitHubApiError> {
  const create = (
    maintainerCanModify: boolean,
  ): Effect.Effect<{ readonly number: number; readonly url: string }, GitHubApiError> =>
    callGitHub("create the pull request", () =>
      octokit.rest.pulls.create({
        ...parameters,
        ...(maintainerCanModify ? { maintainer_can_modify: true } : {}),
      }),
    ).pipe(
      Effect.map((response) => ({ number: response.data.number, url: response.data.html_url })),
    );
  return create(true).pipe(
    Effect.map((pull) => ({ ...pull, maintainerCanModify: true, warnings: [] })),
    Effect.catchTag("GitHubApiError", (error) =>
      error.cause instanceof RequestError && error.cause.status === 422
        ? create(false).pipe(
            Effect.map((pull) => ({
              ...pull,
              maintainerCanModify: false,
              warnings: [
                "Created without maintainer_can_modify because the first attempt was rejected. " +
                  error.message,
              ],
            })),
          )
        : Effect.fail(error),
    ),
  );
}

interface AppliedMetadata {
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * 作成したPRにアサインとラベルを設定します。
 *
 * PRは既に作成済みなので、ここでの失敗はPRの作成の失敗として扱わずに警告にします。
 * 呼び出し側が失敗と見てPRを作り直すと、同じ内容のPRが重複するためです。
 * リポジトリへのpush権限が無いと、
 * APIは失敗せずにアサインとラベルを黙って無視するので、
 * 応答と突き合わせて設定されなかったものも警告にします。
 */
export function setAssigneesAndLabels(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  assignees: readonly string[],
  labels: readonly string[],
): Effect.Effect<AppliedMetadata> {
  if (assignees.length === 0 && labels.length === 0) {
    return Effect.succeed({ assignees: [], labels: [], warnings: [] });
  }
  return callGitHub("set assignees and labels", () =>
    octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      ...(assignees.length > 0 ? { assignees: [...assignees] } : {}),
      ...(labels.length > 0 ? { labels: [...labels] } : {}),
    }),
  ).pipe(
    Effect.map((response) => {
      const actualAssignees = (response.data.assignees ?? []).map((user) => user.login);
      const actualLabels = response.data.labels.flatMap((label) => {
        const name = typeof label === "string" ? label : label.name;
        return name == null ? [] : [name];
      });
      const missingAssignees = missingFrom(assignees, actualAssignees);
      const missingLabels = missingFrom(labels, actualLabels);
      return {
        assignees: actualAssignees,
        labels: actualLabels,
        warnings: [
          ...(missingAssignees.length > 0
            ? [`Assignees were not set: ${missingAssignees.join(", ")}.`]
            : []),
          ...(missingLabels.length > 0
            ? [`Labels were not set: ${missingLabels.join(", ")}.`]
            : []),
        ],
      };
    }),
    Effect.catchTag("GitHubApiError", (error) =>
      Effect.succeed({
        assignees: [],
        labels: [],
        warnings: [`${error.message} The pull request was created without assignees and labels.`],
      }),
    ),
  );
}

/**
 * PRを作成し、続けてアサインとラベルを設定します。
 *
 * `@me`の解決とラベルの検証は、PRを作成する前に行います。
 * PRを作成した後に失敗すると、作り直すと重複してしまうためです。
 */
export function createPullRequest(
  octokit: Octokit,
  input: CreatePullRequestInput,
): Effect.Effect<CreatePullRequestResult, GitHubApiError | UnknownLabelsError> {
  return Effect.gen(function* () {
    const assignees = yield* resolveAssignees(octokit, input.assignees);
    const labels = unique(input.labels);
    yield* validateLabels(octokit, input.owner, input.repo, labels);
    const pull = yield* createPull(octokit, {
      owner: input.owner,
      repo: input.repo,
      head: input.head,
      base: input.base,
      title: input.title,
      body: input.body,
      ...(input.draft ? { draft: true } : {}),
    });
    const metadata = yield* setAssigneesAndLabels(
      octokit,
      input.owner,
      input.repo,
      pull.number,
      assignees,
      labels,
    );
    return {
      number: pull.number,
      url: pull.url,
      maintainerCanModify: pull.maintainerCanModify,
      assignees: metadata.assignees,
      labels: metadata.labels,
      warnings: [...pull.warnings, ...metadata.warnings],
    };
  });
}
