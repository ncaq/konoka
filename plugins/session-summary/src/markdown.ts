/**
 * Markdownを組み立てるための小さな部品のモジュール。
 * transcriptの中身はどんな文字列でもあり得るので、
 * 埋め込んだ文字列が周りの構造を壊さないようにします。
 */

/** ANSIのエスケープシーケンスの開始文字。 */
const escape = String.fromCharCode(0x1b);

/** ベル文字。OSCシーケンスの終端に使われます。 */
const bell = String.fromCharCode(0x07);

/**
 * 端末の色付けなどに使うANSIのエスケープシーケンス。
 * CSIシーケンスとOSCシーケンスを対象にします。
 */
const ansiEscapeSequence = new RegExp(
  `${escape}\\[[0-?]*[ -/]*[@-~]|${escape}\\][^${bell}${escape}]*(?:${bell}|${escape}\\\\)`,
  "g",
);

/** 文字列からANSIのエスケープシーケンスを取り除きます。 */
export function stripAnsi(text: string): string {
  return text.replace(ansiEscapeSequence, "");
}

/** HTMLの要素の中に文字列をそのまま置けるように、特別な意味を持つ文字を実体参照にします。 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 文字列の中で最も長く連続するバッククォートの数を返します。 */
function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

/**
 * 文字列をコードスパンにします。
 * 文字列がバッククォートを含んでいても閉じられないように、区切りを長くします。
 */
export function codeSpan(text: string): string {
  const delimiter = "`".repeat(longestBacktickRun(text) + 1);
  // バッククォートで始まるか終わる場合は、区切りとくっつかないように空白を挟みます。
  const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delimiter}${padding}${text}${padding}${delimiter}`;
}

/**
 * 文字列をフェンスで囲んだコードブロックにします。
 * 文字列がバッククォートのフェンスを含んでいても閉じられないように、フェンスを長くします。
 */
export function codeBlock(text: string, language = ""): string {
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  const body = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return `${fence}${language}\n${body}\n${fence}`;
}

/** 開いているフェンスの情報。 */
interface OpenFence {
  readonly character: string;
  readonly length: number;
}

/** フェンスの開始行。CommonMarkと同じく3つ以上のバッククォートかチルダです。 */
const fenceOpening = /^ {0,3}(`{3,}|~{3,})/;

/** ATX形式の見出しの行。 */
const atxHeading = /^( {0,3})(#{1,6})(?=[ \t]|$)/;

/** 見出しの最も深い段。 */
const deepestHeadingLevel = 6 as const;

/**
 * 1つの発言の本文のMarkdownを、記録の中に埋め込めるように整えます。
 *
 * 本文の見出しを`levels`段だけ深くして、記録の発言ごとの見出しより浅くならないようにします。
 * 最も深い6段を超える分は6段に揃えます。
 * フェンスが閉じられないまま終わっている場合は、
 * 後に続く発言までコードブロックに飲み込まれないように閉じます。
 * フェンスの中の行は変えません。
 */
export function embedMarkdown(text: string, levels: number): string {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  let openFence: OpenFence | undefined;
  const result = lines.map((line) => {
    if (openFence != null) {
      // バッククォートもチルダも正規表現で特別な意味を持たないので、そのまま埋め込めます。
      const closing = new RegExp(`^ {0,3}${openFence.character}{${openFence.length},}[ \\t]*$`);
      if (closing.test(line)) {
        openFence = undefined;
      }
      return line;
    }
    const fence = fenceOpening.exec(line);
    if (fence?.[1] != null) {
      const marker = fence[1];
      const info = line.slice(fence[0].length);
      // バッククォートのフェンスの情報文字列はバッククォートを含められません。
      if (!(marker.startsWith("`") && info.includes("`"))) {
        openFence = { character: marker.charAt(0), length: marker.length };
        return line;
      }
    }
    return line.replace(atxHeading, (_whole, indent: string, hashes: string) => {
      const level = Math.min(deepestHeadingLevel, hashes.length + levels);
      return `${indent}${"#".repeat(level)}`;
    });
  });
  if (openFence != null) {
    result.push(openFence.character.repeat(openFence.length));
  }
  return result.join("\n");
}

/**
 * 文字列の先頭から最大`limit`文字を取り出します。
 * サロゲートペアを分断しないように、コードポイント単位で数えます。
 * 切り詰めた場合は、省略した文字数も返します。
 */
export function truncate(
  text: string,
  limit: number,
): { readonly text: string; readonly omitted: number } {
  const characters = Array.from(text);
  if (characters.length <= limit) {
    return { text, omitted: 0 };
  }
  return {
    text: characters.slice(0, limit).join(""),
    omitted: characters.length - limit,
  };
}

/** 改行を空白にまとめて1行にし、長ければ末尾を省略します。 */
export function oneLine(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const { text: head, omitted } = truncate(collapsed, limit);
  return omitted === 0 ? head : `${head}...`;
}
