import process from "node:process";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { describe, expect } from "vitest";
import { formatMarkdown } from "../src/format-markdown";
import { makeStubPrettierDirectory, restorePathAfterEach } from "./fake-prettier";

describe("formatMarkdown", () => {
  restorePathAfterEach();
  const originalPath = process.env["PATH"] ?? "";

  it.effect("prettierにMarkdownを標準入力で渡して、その出力を返す", () =>
    Effect.gen(function* () {
      const stubDirectory = yield* makeStubPrettierDirectory(
        "#!/bin/sh\nprintf 'FORMATTED:'\ncat\n",
      );
      process.env["PATH"] = `${stubDirectory}:${originalPath}`;
      expect(yield* formatMarkdown("# title\n", "/tmp/out.md")).toBe("FORMATTED:# title\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("書き出し先のパスを`--stdin-filepath`で渡す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const argsDirectory = yield* fs.makeTempDirectoryScoped();
      const argsPath = path.join(argsDirectory, "args");
      const stubDirectory = yield* makeStubPrettierDirectory(
        `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsPath}"\ncat\n`,
      );
      process.env["PATH"] = `${stubDirectory}:${originalPath}`;
      yield* formatMarkdown("# title\n", "/tmp/out.md");
      expect(yield* fs.readFileString(argsPath)).toBe("--stdin-filepath\n/tmp/out.md\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prettierが見つからなければ整形せずに返す", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // 空のディレクトリだけをPATHにしてprettierを見つからなくします。
      process.env["PATH"] = yield* fs.makeTempDirectoryScoped();
      expect(yield* formatMarkdown("# title\n", "/tmp/out.md")).toBe("# title\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prettierが非0で終わったら整形せずに返す", () =>
    Effect.gen(function* () {
      const stubDirectory = yield* makeStubPrettierDirectory(
        "#!/bin/sh\ncat > /dev/null\nprintf 'broken'\nexit 2\n",
      );
      process.env["PATH"] = `${stubDirectory}:${originalPath}`;
      expect(yield* formatMarkdown("# title\n", "/tmp/out.md")).toBe("# title\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
