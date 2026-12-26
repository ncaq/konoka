import { NodeServices } from "@effect/platform-node";
import { describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Ref } from "effect";
import { Command } from "effect/cli";
import { expect } from "vitest";
import {
  assigneeFlag,
  baseFlag,
  draftFlag,
  editmsgArgument,
  headFlag,
  labelFlag,
  ownerFlag,
  repoFlag,
} from "../src/create-pull-request-params";

const params = {
  owner: ownerFlag,
  repo: repoFlag,
  head: headFlag,
  base: baseFlag,
  draft: draftFlag,
  assignees: assigneeFlag,
  labels: labelFlag,
  editmsg: editmsgArgument,
} as const;

const requiredFlags = [
  "--owner",
  "ncaq",
  "--repo",
  "konoka",
  "--head",
  "feat",
  "--base",
  "master",
] as const;

/**
 * フラグや引数の定義だけを検証するため、
 * ハンドラがパース結果を`Ref`に書き込むだけの最小のコマンドを組み立てて実行します。
 */
function parse(
  args: readonly string[],
): Effect.Effect<Command.Command.Config.Infer<typeof params>, unknown, never> {
  return Effect.gen(function* () {
    const captured = yield* Ref.make<Option.Option<Command.Command.Config.Infer<typeof params>>>(
      Option.none(),
    );
    const command = Command.make("probe", params, (input) => Ref.set(captured, Option.some(input)));
    yield* Command.runWith(command, { version: "0.0.0", renderErrors: false })(args);
    const result = yield* Ref.get(captured);
    if (Option.isNone(result)) {
      return yield* Effect.die(new Error("handler was not invoked"));
    }
    return result.value;
  }).pipe(Effect.provide(NodeServices.layer));
}

describe("create-pull-requestのフラグと引数", () => {
  it.effect("必須のフラグだけなら、draftは`false`でアサインとラベルは空になる", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const editmsg = yield* fs.makeTempFileScoped();
      const input = yield* parse([...requiredFlags, editmsg]);
      expect(input).toEqual({
        owner: "ncaq",
        repo: "konoka",
        head: "feat",
        base: "master",
        draft: false,
        assignees: [],
        labels: [],
        editmsg,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("`--assignee`と`--label`は繰り返した順に全て受け取る", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const editmsg = yield* fs.makeTempFileScoped();
      const input = yield* parse([
        ...requiredFlags,
        "--assignee",
        "ncaq",
        "--assignee",
        "octocat",
        "--label",
        "Type: Feature",
        "--label",
        "Priority: Medium",
        editmsg,
      ]);
      expect(input.assignees).toEqual(["ncaq", "octocat"]);
      expect(input.labels).toEqual(["Type: Feature", "Priority: Medium"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("`--draft`を指定すると`true`になる", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const editmsg = yield* fs.makeTempFileScoped();
      const input = yield* parse([...requiredFlags, "--draft", editmsg]);
      expect(input.draft).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("forkからのPRの`<owner>:<branch>`の形のheadをそのまま受け取る", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const editmsg = yield* fs.makeTempFileScoped();
      const input = yield* parse([
        "--owner",
        "NixOS",
        "--repo",
        "nixpkgs",
        "--head",
        "ncaq:feat",
        "--base",
        "master",
        editmsg,
      ]);
      expect(input.head).toBe("ncaq:feat");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("必須のフラグが欠けていると失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const editmsg = yield* fs.makeTempFileScoped();
      const result = yield* parse([
        "--owner",
        "ncaq",
        "--repo",
        "konoka",
        "--head",
        "feat",
        editmsg,
      ]).pipe(Effect.exit);
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("存在しない`PULLREQ_EDITMSG`のパスは失敗する", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const result = yield* parse([...requiredFlags, `${directory}/PULLREQ_EDITMSG`]).pipe(
        Effect.exit,
      );
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
