/**
 * PRレビューを一括投稿するCLIエントリポイント。
 * コマンドライン引数からJSON形式のレビューデータを受け取り、
 * `--patch`で受け取った差分とインラインコメントの行番号を照合してから、
 * GitHub APIでレビューを投稿します。
 * `--patch`を省略した場合は照合する差分が無いので、
 * インラインコメントが無いことだけを確かめます。
 */

import { NodeServices, NodeRuntime } from "@effect/platform-node";
import { Console, Effect, FileSystem, Option } from "effect";
import { Argument, Command } from "effect/cli";
import { dryRunFlag, patchFlag } from "../cli-params";
import { createOctokitClient } from "../client";
import { rejectCommentsWithoutPatch } from "../review-comment-lines";
import { decodeReviewSubmission } from "../review-decoder";
import { previewReview, submitReview } from "../review-poster";
import { type DiffFile, parseNumberedDiff } from "../unified-diff";

const json = Argument.String("json").pipe(
  Argument.withDescription("レビュー投稿用のJSON文字列(ReviewSubmissionSchemaに準拠)。"),
);

const command = Command.make(
  "submit-review",
  { dryRun: dryRunFlag, patch: patchFlag, json },
  ({ dryRun, patch, json }) =>
    Effect.gen(function* () {
      const submission = decodeReviewSubmission(json);
      const fs = yield* FileSystem.FileSystem;
      // get-review-infoが差分を取得できなかった場合は`--patch`が省かれるので、
      // インラインコメントが無いことだけを確かめて空の差分として扱います。
      const diffFiles = yield* Option.match(patch, {
        onSome: (patchPath) => fs.readFileString(patchPath).pipe(Effect.map(parseNumberedDiff)),
        onNone: () =>
          rejectCommentsWithoutPatch(submission.comments ?? ([] as const)).pipe(
            Effect.as([] as const satisfies readonly DiffFile[]),
          ),
      } as const);
      if (dryRun) {
        const params = yield* previewReview(submission, diffFiles);
        yield* Console.log(JSON.stringify({ dryRun: true, params }, null, 2));
        return;
      }
      const octokit = yield* createOctokitClient();
      const submissionResult = yield* submitReview(octokit, submission, diffFiles);
      yield* Console.log(JSON.stringify(submissionResult, null, 2));
    }),
);

const cli = Command.run(command, {
  version: "0.0.0",
});

cli.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
