import { describe, expect, it } from "vitest";
import {
  codeBlock,
  codeSpan,
  embedMarkdown,
  escapeHtml,
  oneLine,
  stripAnsi,
  truncate,
} from "../src/markdown";

const esc = String.fromCharCode(0x1b);
const bel = String.fromCharCode(0x07);

describe("stripAnsi", () => {
  it.each([
    { name: "色付けのCSIシーケンス", input: `${esc}[1mbold${esc}[22m`, expected: "bold" },
    { name: "引数の無いCSIシーケンス", input: `${esc}[Kline`, expected: "line" },
    {
      name: "BELで終わるOSCシーケンス",
      input: `${esc}]8;;https://example.com${bel}link${esc}]8;;${bel}`,
      expected: "link",
    },
    {
      name: "STで終わるOSCシーケンス",
      input: `${esc}]0;title${esc}\\text`,
      expected: "text",
    },
    { name: "エスケープシーケンスの無い文字列", input: "plain", expected: "plain" },
  ])("「$name」を取り除く", ({ input, expected }) => {
    expect(stripAnsi(input)).toBe(expected);
  });
});

describe("escapeHtml", () => {
  it("HTMLで特別な意味を持つ文字を実体参照にする", () => {
    expect(escapeHtml("<a & b>")).toBe("&lt;a &amp; b&gt;");
  });
});

describe("codeSpan", () => {
  it.each([
    { input: "plain", expected: "`plain`" },
    { input: "a`b", expected: "``a`b``" },
    { input: "`a`", expected: "`` `a` ``" },
  ])("「$input」を閉じられないコードスパンにする", ({ input, expected }) => {
    expect(codeSpan(input)).toBe(expected);
  });
});

describe("codeBlock", () => {
  it("言語を付けたフェンスで囲み、末尾の改行を取り除く", () => {
    expect(codeBlock("echo hi\n\n", "bash")).toBe("```bash\necho hi\n```");
  });

  it("中身のフェンスより長いフェンスで囲む", () => {
    expect(codeBlock("```ts\nx\n```", "markdown")).toBe("````markdown\n```ts\nx\n```\n````");
  });

  it("改行コードをLFに揃える", () => {
    expect(codeBlock("a\r\nb\rc")).toBe("```\na\nb\nc\n```");
  });
});

describe("embedMarkdown", () => {
  it("見出しを指定した段数だけ深くする", () => {
    expect(embedMarkdown("# a\n\n## b\n\ntext", 3)).toBe("#### a\n\n##### b\n\ntext");
  });

  it("6段を超える見出しは6段に揃える", () => {
    expect(embedMarkdown("#### a\n###### b", 3)).toBe("###### a\n###### b");
  });

  it("見出しではない`#`で始まる行は変えない", () => {
    expect(embedMarkdown("#hashtag\n####### seven", 3)).toBe("#hashtag\n####### seven");
  });

  it("中身の無い見出しも深くする", () => {
    expect(embedMarkdown("#\ntext", 3)).toBe("####\ntext");
  });

  it("フェンスの中の行は変えない", () => {
    const text = "```bash\n# comment\n```\n# heading";
    expect(embedMarkdown(text, 3)).toBe("```bash\n# comment\n```\n#### heading");
  });

  it("チルダのフェンスの中の行も変えない", () => {
    const text = "~~~\n# comment\n```\n# still code\n~~~\n# heading";
    expect(embedMarkdown(text, 3)).toBe("~~~\n# comment\n```\n# still code\n~~~\n#### heading");
  });

  it("開いたフェンスより短いフェンスでは閉じない", () => {
    const text = "````\n```\n# code\n````\n# heading";
    expect(embedMarkdown(text, 3)).toBe("````\n```\n# code\n````\n#### heading");
  });

  it("閉じられていないフェンスを閉じる", () => {
    expect(embedMarkdown("text\n````ts\nconst x = 1;", 3)).toBe("text\n````ts\nconst x = 1;\n````");
  });

  it("バッククォートを含む情報文字列の行はフェンスとして扱わない", () => {
    expect(embedMarkdown("``` `a` ```\n# heading", 3)).toBe("``` `a` ```\n#### heading");
  });
});

describe("truncate", () => {
  it("上限以内なら切り詰めない", () => {
    expect(truncate("abc", 3)).toEqual({ text: "abc", omitted: 0 });
  });

  it("上限を超えた分を省略し、その文字数を返す", () => {
    expect(truncate("abcdef", 4)).toEqual({ text: "abcd", omitted: 2 });
  });

  it("サロゲートペアを分断せずに1文字として数える", () => {
    expect(truncate("🍣🍣🍣", 2)).toEqual({ text: "🍣🍣", omitted: 1 });
  });
});

describe("oneLine", () => {
  it("改行と連続する空白を1つの空白にまとめる", () => {
    expect(oneLine("  a\n  b\tc  ", 100)).toBe("a b c");
  });

  it("長い場合は末尾を省略する", () => {
    expect(oneLine("abcdef", 3)).toBe("abc...");
  });
});
