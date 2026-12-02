/**
 * transcriptから読み取った行を、後から読み返せるMarkdownの記録に変換するモジュール。
 *
 * 記録は`## 全文の記録`の見出しから始まり、
 * 発言者が変わるごとに`###`の見出しを置きます。
 * 要約を上に置いて1つのファイルにまとめた時に、
 * 要約の`#`のタイトルの下に並ぶようにするためです。
 */

import { Predicate } from "effect";
import {
  codeBlock,
  codeSpan,
  embedMarkdown,
  escapeHtml,
  oneLine,
  stripAnsi,
  truncate,
} from "./markdown";
import {
  parseContentBlocks,
  parseOrigin,
  type AssistantEntry,
  type ToolResultBlock,
  type ToolUseBlock,
  type TranscriptEntry,
  type UserEntry,
} from "./transcript";

/** 記録の変換の設定。 */
export interface RenderOptions {
  /** 時刻を表示するタイムゾーン。省略すると実行環境のタイムゾーンを使います。 */
  readonly timeZone?: string | undefined;
  /**
   * ツールの結果やタスクの通知を記録する最大の文字数。
   * 超えた分は省略します。
   * 0ならツールの結果を記録しません。
   */
  readonly toolResultLimit: number;
}

/** 記録の発言者。`peer`はサブエージェントなどの他のエージェントです。 */
type Speaker = "user" | "assistant" | "peer" | "system";

/** 発言者ごとの見出しの名前。 */
const speakerLabels = {
  user: "ユーザ",
  assistant: "Claude",
  peer: "エージェント",
  system: "システム",
} as const satisfies Record<Speaker, string>;

/** 記録の1つの塊。同じ発言者の塊が続く間は見出しを1つにまとめます。 */
interface Item {
  readonly speaker: Speaker;
  readonly timestamp: string | undefined;
  readonly markdown: string;
}

/** 発言の本文の見出しを深くする段数。発言ごとの`###`より深くします。 */
const bodyHeadingShift = 3 as const;

/** ツールの呼び出しの概要に使う入力のフィールド。前にあるものほど優先します。 */
const toolHintKeys = [
  "description",
  "file_path",
  "path",
  "pattern",
  "url",
  "query",
  "skill",
  "command",
] as const;

/** ツールの呼び出しの概要の最大の文字数。 */
const toolHintLimit = 120 as const;

/** ISO 8601形式の時刻を、記録に表示する形式に変換します。読み取れない場合は`undefined`を返します。 */
export function formatTimestamp(
  timestamp: string | undefined,
  timeZone: string | undefined,
): string | undefined {
  if (timestamp == null) {
    return undefined;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  // スウェーデンの書式はISO 8601に近い`2026-12-02 22:20:27`の形になります。
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** 文字列の中から、指定したタグで囲まれた最初の部分を取り出します。 */
function extractTag(text: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return match?.[1];
}

/** 文字列から、指定したタグで囲まれた部分を全て取り除きます。 */
function removeTag(text: string, tag: string): string {
  return text.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g"), "");
}

/** 長い文字列を上限まで切り詰めてコードブロックにし、省略した場合はその旨を書き添えます。 */
function limitedCodeBlock(text: string, limit: number, language: string): string {
  const { text: head, omitted } = truncate(text, limit);
  const block = codeBlock(head, language);
  return omitted === 0 ? block : `${block}\n\n(以下${omitted}文字を省略しました)`;
}

/** 折りたたみの要素にします。中身はMarkdownとして解釈されるように空行で囲みます。 */
function details(summary: string, body: string): string {
  return `<details>\n<summary>${escapeHtml(summary)}</summary>\n\n${body}\n\n</details>`;
}

/** Claude Codeが発言の中に埋め込む、端末の操作の入出力のタグと、コードブロックの言語。 */
const terminalTags = [
  { tag: "bash-input", language: "bash" },
  { tag: "bash-stdout", language: "text" },
  { tag: "bash-stderr", language: "text" },
  { tag: "local-command-stdout", language: "text" },
  { tag: "local-command-stderr", language: "text" },
] as const;

/** 文字列で書かれたユーザ側の発言を記録の塊に変換します。 */
function renderUserText(
  rawText: string,
  timestamp: string | undefined,
  options: RenderOptions,
): Item[] {
  // システムからの注入は記録しません。
  const text = removeTag(removeTag(rawText, "system-reminder"), "local-command-caveat").trim();
  if (text === "") {
    return [];
  }
  // スラッシュコマンドやスキルの呼び出しは、入力した通りのコマンドの行にします。
  const commandName = extractTag(text, "command-name");
  if (commandName != null) {
    const commandArgs = extractTag(text, "command-args") ?? "";
    const commandLine = `${commandName.trim()} ${commandArgs.trim()}`.trim();
    return [{ speaker: "user", timestamp, markdown: codeBlock(commandLine, "text") }];
  }
  // バックグラウンドのタスクの完了などの通知は、ユーザではなくシステムからの発言にします。
  if (text.startsWith("<task-notification>")) {
    const summary = extractTag(text, "summary")?.trim();
    const heading = summary == null || summary === "" ? "タスクの通知" : `タスクの通知: ${summary}`;
    const markdown =
      options.toolResultLimit > 0
        ? details(heading, limitedCodeBlock(text, options.toolResultLimit, "xml"))
        : escapeHtml(heading);
    return [{ speaker: "system", timestamp, markdown }];
  }
  const terminalContents = terminalTags.flatMap(({ tag, language }) => {
    const content = extractTag(text, tag);
    return content == null ? [] : [{ content: stripAnsi(content).trim(), language }];
  });
  // 出力が空のタグだけの発言は、何も記録しません。
  if (terminalContents.length > 0) {
    const blocks = terminalContents
      .filter(({ content }) => content !== "")
      .map(({ content, language }) => codeBlock(content, language));
    return blocks.length === 0
      ? []
      : [{ speaker: "user", timestamp, markdown: blocks.join("\n\n") }];
  }
  return [{ speaker: "user", timestamp, markdown: embedMarkdown(text, bodyHeadingShift) }];
}

/** ツールの結果の内容を文字列にします。 */
function toolResultText(result: ToolResultBlock): string {
  const content = result.content;
  if (content == null) {
    return "";
  }
  if (typeof content === "string") {
    return stripAnsi(content);
  }
  return stripAnsi(
    parseContentBlocks(content)
      .flatMap((block) => {
        switch (block.type) {
          case "text":
            return [block.text];
          case "image":
            return ["(画像)"];
          default:
            return [];
        }
      })
      .join("\n"),
  );
}

/** ツールの結果を記録のMarkdownにします。 */
function renderToolResult(result: ToolResultBlock, limit: number): string {
  const label = result.is_error === true ? "エラー:" : "結果:";
  const text = toolResultText(result);
  if (text.trim() === "") {
    return `${label} (出力なし)`;
  }
  return `${label}\n\n${limitedCodeBlock(text, limit, "text")}`;
}

/** ツールの呼び出しの入力から、概要に使う短い説明を選びます。 */
function toolHint(input: unknown): string | undefined {
  if (!Predicate.isObject(input)) {
    return undefined;
  }
  for (const key of toolHintKeys) {
    const value = input[key];
    if (Predicate.isString(value) && value.trim() !== "") {
      return oneLine(value, toolHintLimit);
    }
  }
  return undefined;
}

/** ツールの呼び出しの入力を記録のMarkdownにします。 */
function renderToolInput(name: string, input: unknown): string | undefined {
  if (name === "Bash" && Predicate.isObject(input) && Predicate.isString(input["command"])) {
    return codeBlock(input["command"], "bash");
  }
  if (input == null || (Predicate.isObject(input) && Object.keys(input).length === 0)) {
    return undefined;
  }
  return codeBlock(JSON.stringify(input, null, 2), "json");
}

/** ツールの呼び出しと、その結果を折りたたみの要素にまとめます。 */
function renderToolUse(
  toolUse: ToolUseBlock,
  result: ToolResultBlock | undefined,
  options: RenderOptions,
): string {
  const hint = toolHint(toolUse.input);
  const summary = hint == null ? toolUse.name : `${toolUse.name}: ${hint}`;
  const input = renderToolInput(toolUse.name, toolUse.input);
  const output =
    result != null && options.toolResultLimit > 0
      ? renderToolResult(result, options.toolResultLimit)
      : undefined;
  const body = [input, output].filter((part) => part != null).join("\n\n");
  return details(summary, body === "" ? "(入力なし)" : body);
}

/** ユーザ側の行の内容のテキストを全て連結します。 */
function userEntryText(entry: UserEntry): string {
  return typeof entry.message.content === "string"
    ? entry.message.content
    : parseContentBlocks(entry.message.content)
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n\n");
}

/**
 * サブエージェントなどの他のエージェントからのメッセージを記録の塊にします。
 * 本文は`<agent-message>`の中身で、他のエージェントが書いた文章をそのまま残すためにコードブロックにします。
 */
function renderPeerMessage(
  text: string,
  from: string | undefined,
  timestamp: string | undefined,
): Item[] {
  const body = (/<agent-message[^>]*>([\s\S]*?)<\/agent-message>/.exec(text)?.[1] ?? text).trim();
  if (body === "") {
    return [];
  }
  const summary =
    from == null ? "エージェントからのメッセージ" : `エージェント${from}からのメッセージ`;
  return [{ speaker: "peer", timestamp, markdown: details(summary, codeBlock(body, "text")) }];
}

/** ユーザ側の行を記録の塊に変換します。 */
function renderUserEntry(
  entry: UserEntry,
  renderedToolUseIds: ReadonlySet<string>,
  options: RenderOptions,
): Item[] {
  const timestamp = entry.timestamp;
  const origin = parseOrigin(entry);
  // サブエージェントの報告は、Claude Codeのバージョンによってはスキルの本文と同じく`isMeta`が付きますが、
  // 何をしたかの記録として残します。
  if (origin?.kind === "peer") {
    return renderPeerMessage(userEntryText(entry), origin.from, timestamp);
  }
  // スキルの本文などのシステムからの注入は記録しません。
  if (entry.isMeta === true) {
    return [];
  }
  if (entry.isCompactSummary === true) {
    return [
      {
        speaker: "system",
        timestamp,
        markdown: details(
          "コンテキストの圧縮で作られた要約",
          embedMarkdown(
            removeTag(userEntryText(entry), "system-reminder").trim(),
            bodyHeadingShift,
          ),
        ),
      },
    ];
  }
  if (typeof entry.message.content === "string") {
    return renderUserText(entry.message.content, timestamp, options);
  }
  return parseContentBlocks(entry.message.content).flatMap((block): Item[] => {
    switch (block.type) {
      case "text":
        return renderUserText(block.text, timestamp, options);
      case "image":
        return [{ speaker: "user", timestamp, markdown: "(画像)" }];
      case "tool_result":
        // 呼び出しと一緒に記録した結果は、ここでは記録しません。
        if (renderedToolUseIds.has(block.tool_use_id) || options.toolResultLimit === 0) {
          return [];
        }
        return [
          {
            speaker: "assistant",
            timestamp,
            markdown: details("ツールの結果", renderToolResult(block, options.toolResultLimit)),
          },
        ];
      default:
        return [];
    }
  });
}

/** Claudeの応答の行を記録の塊に変換します。 */
function renderAssistantEntry(
  entry: AssistantEntry,
  toolResults: ReadonlyMap<string, ToolResultBlock>,
  options: RenderOptions,
): Item[] {
  const timestamp = entry.timestamp;
  return parseContentBlocks(entry.message.content).flatMap((block): Item[] => {
    switch (block.type) {
      case "text":
        return block.text.trim() === ""
          ? []
          : [
              {
                speaker: "assistant",
                timestamp,
                markdown: embedMarkdown(block.text, bodyHeadingShift),
              },
            ];
      case "tool_use":
        return [
          {
            speaker: "assistant",
            timestamp,
            markdown: renderToolUse(block, toolResults.get(block.id), options),
          },
        ];
      default:
        return [];
    }
  });
}

/** 記録の冒頭に置く、セッションの情報。 */
interface SessionInfo {
  readonly title: string | undefined;
  readonly sessionId: string | undefined;
  readonly cwd: string | undefined;
  readonly gitBranch: string | undefined;
  readonly version: string | undefined;
  readonly firstTimestamp: string | undefined;
  readonly lastTimestamp: string | undefined;
  readonly models: readonly string[];
  readonly prUrls: readonly string[];
}

/** transcriptの行からセッションの情報を集めます。 */
function collectSessionInfo(entries: readonly TranscriptEntry[]): SessionInfo {
  let aiTitle: string | undefined;
  let customTitle: string | undefined;
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let gitBranch: string | undefined;
  let version: string | undefined;
  let firstTimestamp: string | undefined;
  let lastTimestamp: string | undefined;
  const models = new Set<string>();
  const prUrls = new Set<string>();
  for (const entry of entries) {
    switch (entry.type) {
      case "ai-title":
        aiTitle = entry.aiTitle;
        break;
      case "custom-title":
        customTitle = entry.customTitle;
        break;
      case "pr-link":
        prUrls.add(entry.prUrl);
        break;
      case "user":
      case "assistant":
      case "system":
        sessionId ??= entry.sessionId;
        cwd ??= entry.cwd;
        gitBranch ??= entry.gitBranch;
        // 途中で更新されることがあるので、最後の値を使います。
        version = entry.version ?? version;
        if (entry.type !== "system" && entry.timestamp != null) {
          firstTimestamp ??= entry.timestamp;
          lastTimestamp = entry.timestamp;
        }
        // `<synthetic>`はClaude Codeが自分で差し込んだ応答で、モデルの名前ではありません。
        if (
          entry.type === "assistant" &&
          entry.message.model != null &&
          !entry.message.model.startsWith("<")
        ) {
          models.add(entry.message.model);
        }
        break;
    }
  }
  return {
    // ユーザが付けたタイトルを優先します。
    title: customTitle ?? aiTitle,
    sessionId,
    cwd,
    gitBranch,
    version,
    firstTimestamp,
    lastTimestamp,
    models: [...models],
    prUrls: [...prUrls],
  };
}

/** セッションの情報を記録の冒頭のリストにします。 */
function renderSessionInfo(info: SessionInfo, timeZone: string | undefined): string {
  const resolvedTimeZone = new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
    .timeZone;
  const firstTime = formatTimestamp(info.firstTimestamp, timeZone);
  const lastTime = formatTimestamp(info.lastTimestamp, timeZone);
  const lines = [
    info.title == null ? undefined : `- タイトル: ${escapeHtml(oneLine(info.title, 200))}`,
    info.sessionId == null ? undefined : `- セッションID: ${codeSpan(info.sessionId)}`,
    info.cwd == null ? undefined : `- 作業ディレクトリ: ${codeSpan(info.cwd)}`,
    info.gitBranch == null || info.gitBranch === ""
      ? undefined
      : `- ブランチ: ${codeSpan(info.gitBranch)}`,
    firstTime == null ? undefined : `- 開始: ${firstTime}`,
    lastTime == null ? undefined : `- 最後の発言: ${lastTime}`,
    `- タイムゾーン: ${codeSpan(resolvedTimeZone)}`,
    info.version == null ? undefined : `- Claude Codeのバージョン: ${codeSpan(info.version)}`,
    info.models.length === 0
      ? undefined
      : `- モデル: ${info.models.map((model) => codeSpan(model)).join(", ")}`,
    info.prUrls.length === 0
      ? undefined
      : ["- PR:", ...info.prUrls.map((url) => `  - <${url}>`)].join("\n"),
  ];
  return lines.filter((line) => line != null).join("\n");
}

/** 記録の塊を、発言者が変わるごとに見出しを置いて連結します。 */
function joinItems(items: readonly Item[], timeZone: string | undefined): string {
  const sections: string[] = [];
  let previousSpeaker: Speaker | undefined;
  for (const item of items) {
    if (item.speaker !== previousSpeaker) {
      const time = formatTimestamp(item.timestamp, timeZone);
      const label = speakerLabels[item.speaker];
      sections.push(time == null ? `### ${label}` : `### ${label} ${time}`);
      previousSpeaker = item.speaker;
    }
    sections.push(item.markdown);
  }
  return sections.join("\n\n");
}

/**
 * transcriptの行を、全文の記録のMarkdownに変換します。
 *
 * ユーザの発言とClaudeの応答とツールの呼び出しを、transcriptに書かれた順に並べます。
 * ツールの結果は対応する呼び出しの直後にまとめます。
 * スキルの本文などのシステムからの注入、思考の過程、サブエージェントの会話は記録しません。
 * サブエージェントの最終的な報告は、呼び出したツールの結果か、
 * エージェントからのメッセージとして記録されます。
 */
export function renderTranscript(
  entries: readonly TranscriptEntry[],
  options: RenderOptions,
): string {
  const isSidechain = (entry: TranscriptEntry): boolean =>
    "isSidechain" in entry && entry.isSidechain === true;
  // 古いClaude Codeはサブエージェントの会話もメインのtranscriptに混ぜて書いていたので取り除きます。
  // ただしサブエージェントのtranscriptそのものを渡された場合は、全ての行がサブエージェントの会話なので残します。
  const hasMainConversation = entries.some(
    (entry) => (entry.type === "user" || entry.type === "assistant") && !isSidechain(entry),
  );
  const mainEntries = hasMainConversation
    ? entries.filter((entry) => !isSidechain(entry))
    : entries;
  const toolResults = new Map<string, ToolResultBlock>();
  const toolUseIds = new Set<string>();
  for (const entry of mainEntries) {
    if (entry.type === "user" && typeof entry.message.content !== "string") {
      for (const block of parseContentBlocks(entry.message.content)) {
        if (block.type === "tool_result") {
          toolResults.set(block.tool_use_id, block);
        }
      }
    }
    if (entry.type === "assistant") {
      for (const block of parseContentBlocks(entry.message.content)) {
        if (block.type === "tool_use") {
          toolUseIds.add(block.id);
        }
      }
    }
  }
  const items = mainEntries.flatMap((entry): Item[] => {
    switch (entry.type) {
      case "user":
        return renderUserEntry(entry, toolUseIds, options);
      case "assistant":
        return renderAssistantEntry(entry, toolResults, options);
      case "system":
        return entry.subtype === "compact_boundary"
          ? [
              {
                speaker: "system",
                timestamp: entry.timestamp,
                markdown: "ここでコンテキストが圧縮されました。",
              },
            ]
          : [];
      default:
        return [];
    }
  });
  const info = renderSessionInfo(collectSessionInfo(mainEntries), options.timeZone);
  const header = [
    "## 全文の記録",
    "Claude Codeのセッションのtranscriptから機械的に変換した記録です。",
    info,
  ].join("\n\n");
  const body = joinItems(items, options.timeZone);
  return body === "" ? `${header}\n` : `${header}\n\n${body}\n`;
}

/** transcriptの行に、記録に残す会話が含まれているかどうかを判定します。 */
export function hasConversation(entries: readonly TranscriptEntry[]): boolean {
  return entries.some((entry) => entry.type === "user" || entry.type === "assistant");
}
