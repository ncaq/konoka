import { describe, expect, it } from "vitest";
import { formatTimestamp, hasConversation, renderTranscript } from "../src/render-transcript";
import { parseTranscript, type TranscriptEntry } from "../src/transcript";

/** 実際のtranscriptと同じく、1行ごとのJSONから読み取った行を作ります。 */
function entries(...lines: readonly unknown[]): readonly TranscriptEntry[] {
  return parseTranscript(lines.map((line) => JSON.stringify(line)).join("\n"));
}

/** ユーザの入力の行。 */
function userLine(content: unknown, extra: Record<string, unknown> = {}): unknown {
  return {
    type: "user",
    timestamp: "2026-12-02T13:20:27.000Z",
    sessionId: "session-1",
    cwd: "/home/user/project",
    gitBranch: "master",
    version: "2.1.332",
    origin: { kind: "human" },
    message: { role: "user", content },
    ...extra,
  };
}

/** Claudeの応答の行。 */
function assistantLine(content: readonly unknown[], extra: Record<string, unknown> = {}): unknown {
  return {
    type: "assistant",
    timestamp: "2026-12-02T13:20:28.000Z",
    sessionId: "session-1",
    message: { model: "claude-opus-5-5", role: "assistant", content },
    ...extra,
  };
}

const options = { timeZone: "UTC", toolResultLimit: 100 } as const;

/** 記録から`### `で始まる見出しの行だけを取り出します。 */
function headings(markdown: string): readonly string[] {
  return markdown.split("\n").filter((line) => line.startsWith("### "));
}

describe("formatTimestamp", () => {
  it("指定したタイムゾーンで表示する", () => {
    expect(formatTimestamp("2026-12-02T13:20:27.276Z", "Asia/Tokyo")).toBe("2026-12-02 22:20:27");
  });

  it.each([
    { name: "時刻が無い", timestamp: undefined },
    { name: "時刻を読み取れない", timestamp: "not a date" },
  ])("「$name」場合は`undefined`を返す", ({ timestamp }) => {
    expect(formatTimestamp(timestamp, "UTC")).toBeUndefined();
  });
});

describe("renderTranscript", () => {
  it("冒頭にセッションの情報を書く", () => {
    const markdown = renderTranscript(
      entries(
        { type: "ai-title", aiTitle: "自動のタイトル" },
        { type: "custom-title", customTitle: "付けたタイトル" },
        userLine("hello"),
        assistantLine([{ type: "text", text: "hi" }], { version: "2.1.333" }),
        assistantLine([{ type: "text", text: "synthetic" }], {
          message: { model: "<synthetic>", content: [] },
        }),
        { type: "pr-link", prUrl: "https://github.com/ncaq/konoka/pull/1" },
        { type: "pr-link", prUrl: "https://github.com/ncaq/konoka/pull/1" },
      ),
      options,
    );
    expect(markdown).toContain(
      [
        "## 全文の記録",
        "",
        "Claude Codeのセッションのtranscriptから機械的に変換した記録です。",
        "",
        "- タイトル: 付けたタイトル",
        "- セッションID: `session-1`",
        "- 作業ディレクトリ: `/home/user/project`",
        "- ブランチ: `master`",
        "- 開始: 2026-12-02 13:20:27",
        "- 最後の発言: 2026-12-02 13:20:28",
        "- タイムゾーン: `UTC`",
        "- Claude Codeのバージョン: `2.1.333`",
        "- モデル: `claude-opus-5-5`",
        "- PR:",
        "  - <https://github.com/ncaq/konoka/pull/1>",
      ].join("\n"),
    );
  });

  it("発言者が変わるごとに見出しを置き、同じ発言者の塊はまとめる", () => {
    const markdown = renderTranscript(
      entries(
        userLine("質問です"),
        assistantLine([{ type: "text", text: "1つ目" }]),
        assistantLine([{ type: "text", text: "2つ目" }]),
        userLine("次の質問です", { timestamp: "2026-12-02T13:21:00.000Z" }),
      ),
      options,
    );
    expect(headings(markdown)).toEqual([
      "### ユーザ 2026-12-02 13:20:27",
      "### Claude 2026-12-02 13:20:28",
      "### ユーザ 2026-12-02 13:21:00",
    ]);
    expect(markdown).toContain("### Claude 2026-12-02 13:20:28\n\n1つ目\n\n2つ目\n\n### ユーザ");
  });

  it("本文の見出しを発言の見出しより深くする", () => {
    const markdown = renderTranscript(
      entries(userLine("# 見出し"), assistantLine([{ type: "text", text: "## 節" }])),
      options,
    );
    expect(markdown).toContain("#### 見出し");
    expect(markdown).toContain("##### 節");
  });

  it("スキルの本文などのシステムからの注入と思考の過程を記録しない", () => {
    const markdown = renderTranscript(
      entries(
        userLine("スキルの本文", { isMeta: true }),
        userLine("<system-reminder>注入</system-reminder>"),
        userLine("本当の入力<system-reminder>注入</system-reminder>"),
        assistantLine([{ type: "thinking", thinking: "考え中", signature: "x" }]),
      ),
      options,
    );
    expect(markdown).not.toContain("スキルの本文");
    expect(markdown).not.toContain("注入");
    expect(markdown).not.toContain("考え中");
    expect(markdown).toContain("本当の入力");
    expect(headings(markdown)).toEqual(["### ユーザ 2026-12-02 13:20:27"]);
  });

  it("サブエージェントの会話の行を記録しない", () => {
    const markdown = renderTranscript(
      entries(userLine("main"), userLine("sidechain", { isSidechain: true })),
      options,
    );
    expect(markdown).toContain("main");
    expect(markdown).not.toContain("sidechain");
  });

  it("サブエージェントのtranscriptそのものなら全ての行を記録する", () => {
    const markdown = renderTranscript(
      entries(
        userLine("subagent prompt", { isSidechain: true }),
        assistantLine([{ type: "text", text: "subagent answer" }], { isSidechain: true }),
      ),
      options,
    );
    expect(markdown).toContain("subagent prompt");
    expect(markdown).toContain("subagent answer");
  });

  it("スラッシュコマンドの呼び出しを入力した通りのコマンドの行にする", () => {
    const markdown = renderTranscript(
      entries(
        userLine(
          "<command-message>commit:commit</command-message>\n" +
            "<command-name>/commit:commit</command-name>\n" +
            "<command-args>auto</command-args>",
        ),
        userLine("<command-name>/clear</command-name>\n<command-message>clear</command-message>"),
      ),
      options,
    );
    expect(markdown).toContain("```text\n/commit:commit auto\n```");
    expect(markdown).toContain("```text\n/clear\n```");
    expect(markdown).not.toContain("command-message");
  });

  it("端末の操作の入出力をコードブロックにし、色付けを取り除く", () => {
    const esc = String.fromCharCode(0x1b);
    const markdown = renderTranscript(
      entries(
        userLine("<bash-input>ls</bash-input>"),
        userLine("<bash-stdout>file</bash-stdout><bash-stderr></bash-stderr>"),
        userLine(`<local-command-stdout>${esc}[2mCompacted ${esc}[22m</local-command-stdout>`),
      ),
      options,
    );
    expect(markdown).toContain("```bash\nls\n```");
    expect(markdown).toContain("```text\nfile\n```");
    expect(markdown).toContain("```text\nCompacted\n```");
    expect(markdown).not.toContain("bash-stderr");
  });

  it("出力が空のタグだけの発言は記録しない", () => {
    const markdown = renderTranscript(
      entries(userLine("<bash-stdout></bash-stdout><bash-stderr>\n</bash-stderr>")),
      options,
    );
    expect(markdown).not.toContain("bash-stdout");
    expect(headings(markdown)).toEqual([]);
  });

  it("ツールの呼び出しの直後に対応する結果をまとめる", () => {
    const markdown = renderTranscript(
      entries(
        assistantLine([
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: { command: "git status", description: "Show <status>" },
          },
        ]),
        assistantLine([
          { type: "tool_use", id: "toolu_2", name: "Read", input: { file_path: "/a.txt" } },
        ]),
        userLine([{ type: "tool_result", tool_use_id: "toolu_1", content: "clean" }]),
        userLine([
          {
            type: "tool_result",
            tool_use_id: "toolu_2",
            is_error: true,
            content: [{ type: "text", text: "not found" }],
          },
        ]),
      ),
      options,
    );
    expect(markdown).toContain(
      [
        "<details>",
        "<summary>Bash: Show &lt;status&gt;</summary>",
        "",
        "```bash",
        "git status",
        "```",
        "",
        "結果:",
        "",
        "```text",
        "clean",
        "```",
        "",
        "</details>",
      ].join("\n"),
    );
    expect(markdown).toContain(
      [
        "<summary>Read: /a.txt</summary>",
        "",
        "```json",
        "{",
        '  "file_path": "/a.txt"',
        "}",
        "```",
        "",
        "エラー:",
        "",
        "```text",
        "not found",
        "```",
      ].join("\n"),
    );
    // 結果はユーザの発言として別に記録しません。
    expect(headings(markdown)).toEqual(["### Claude 2026-12-02 13:20:28"]);
  });

  it("長いツールの結果を上限まで切り詰める", () => {
    const markdown = renderTranscript(
      entries(
        assistantLine([{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "x" } }]),
        userLine([{ type: "tool_result", tool_use_id: "toolu_1", content: "a".repeat(150) }]),
      ),
      options,
    );
    expect(markdown).toContain(
      `\`\`\`text\n${"a".repeat(100)}\n\`\`\`\n\n(以下50文字を省略しました)`,
    );
  });

  it("上限が0ならツールの結果を記録しない", () => {
    const markdown = renderTranscript(
      entries(
        assistantLine([{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "x" } }]),
        userLine([{ type: "tool_result", tool_use_id: "toolu_1", content: "secret output" }]),
        userLine([{ type: "tool_result", tool_use_id: "toolu_orphan", content: "orphan output" }]),
      ),
      { ...options, toolResultLimit: 0 },
    );
    expect(markdown).toContain("```bash\nx\n```");
    expect(markdown).not.toContain("secret output");
    expect(markdown).not.toContain("orphan output");
  });

  it("対応する呼び出しが無いツールの結果もその場に記録する", () => {
    const markdown = renderTranscript(
      entries(userLine([{ type: "tool_result", tool_use_id: "toolu_orphan", content: "orphan" }])),
      options,
    );
    expect(markdown).toContain("<summary>ツールの結果</summary>");
    expect(markdown).toContain("```text\norphan\n```");
  });

  it("他のエージェントからのメッセージを`isMeta`が付いていても記録する", () => {
    const markdown = renderTranscript(
      entries(
        userLine(
          [
            "Another Claude session sent a message:",
            '<agent-message from="agent-1">',
            "  報告です",
            "</agent-message>",
            "",
            "注意書き",
          ].join("\n"),
          { origin: { kind: "peer", from: "agent-1" }, isMeta: true },
        ),
      ),
      options,
    );
    expect(headings(markdown)).toEqual(["### エージェント 2026-12-02 13:20:27"]);
    expect(markdown).toContain("<summary>エージェントagent-1からのメッセージ</summary>");
    expect(markdown).toContain("```text\n報告です\n```");
    expect(markdown).not.toContain("注意書き");
  });

  it("タスクの通知をシステムからの発言にする", () => {
    const notification = [
      "<task-notification>",
      "<task-id>t1</task-id>",
      "<summary>Agent finished</summary>",
      "</task-notification>",
    ].join("\n");
    const markdown = renderTranscript(
      entries(userLine(notification, { origin: { kind: "task-notification" } })),
      options,
    );
    expect(headings(markdown)).toEqual(["### システム 2026-12-02 13:20:27"]);
    expect(markdown).toContain("<summary>タスクの通知: Agent finished</summary>");
    expect(markdown).toContain(`\`\`\`xml\n${notification}\n\`\`\``);
  });

  it("コンテキストの圧縮を記録し、圧縮で作られた要約を折りたたむ", () => {
    const markdown = renderTranscript(
      entries(
        { type: "system", subtype: "compact_boundary", timestamp: "2026-12-02T13:20:27.000Z" },
        userLine("# Summary\n<system-reminder>注入</system-reminder>\n要約の本文", {
          isCompactSummary: true,
        }),
        { type: "system", subtype: "turn_duration", timestamp: "2026-12-02T13:20:27.000Z" },
      ),
      options,
    );
    expect(headings(markdown)).toEqual(["### システム 2026-12-02 13:20:27"]);
    expect(markdown).toContain("ここでコンテキストが圧縮されました。");
    expect(markdown).toContain("<summary>コンテキストの圧縮で作られた要約</summary>");
    expect(markdown).toContain("#### Summary");
    expect(markdown).toContain("要約の本文");
    expect(markdown).not.toContain("注入");
  });

  it("画像は種類だけを記録する", () => {
    const markdown = renderTranscript(
      entries(
        userLine([
          { type: "text", text: "この画像を見て" },
          { type: "image", source: { type: "base64", data: "AAAA" } },
        ]),
      ),
      options,
    );
    expect(markdown).toContain("この画像を見て\n\n(画像)");
    expect(markdown).not.toContain("AAAA");
  });
});

describe("hasConversation", () => {
  it("ユーザかClaudeの行があれば`true`を返す", () => {
    expect(hasConversation(entries(userLine("hello")))).toBe(true);
  });

  it("会話の行が無ければ`false`を返す", () => {
    expect(hasConversation(entries({ type: "ai-title", aiTitle: "title" }))).toBe(false);
  });
});
