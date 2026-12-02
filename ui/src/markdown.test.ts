import { describe, expect, it } from "vitest";
import { inline, parseMarkdown, safeHref } from "./markdown";

describe("parseMarkdown", () => {
  it("treats #-lines that are not headings as paragraph text (used to hang the tab)", () => {
    for (const l of ["#1 priority", "#hashtag", "####### x", "#"]) {
      expect(parseMarkdown(l)).toEqual([{ t: "p", inl: [{ t: "text", v: l }] }]);
    }
    expect(parseMarkdown("intro\n#1 priority\nmore")).toEqual([{ t: "p", inl: [{ t: "text", v: "intro #1 priority more" }] }]);
  });
  it("parses headings h1-h6 onto h4-h6", () => {
    expect(parseMarkdown("# A\n## B\n### C\n###### F").map((b) => b.t === "h" && b.level)).toEqual([4, 4, 5, 6]);
    expect(parseMarkdown("para\n## Next")).toEqual([
      { t: "p", inl: [{ t: "text", v: "para" }] },
      { t: "h", level: 4, inl: [{ t: "text", v: "Next" }] },
    ]);
  });
  it("parses lists with continuation lines", () => {
    expect(parseMarkdown("- one\n  wrapped\n* two\n\n1. first\n2. second")).toEqual([
      { t: "list", ordered: false, items: [[{ t: "text", v: "one wrapped" }], [{ t: "text", v: "two" }]] },
      { t: "list", ordered: true, items: [[{ t: "text", v: "first" }], [{ t: "text", v: "second" }]] },
    ]);
  });
  it("parses code fences verbatim, including unclosed ones", () => {
    expect(parseMarkdown("```ts\n# not a heading\n- not a list\n```\nafter")).toEqual([
      { t: "pre", text: "# not a heading\n- not a list" },
      { t: "p", inl: [{ t: "text", v: "after" }] },
    ]);
    expect(parseMarkdown("```\ncode")).toEqual([{ t: "pre", text: "code" }]);
  });
  it("parses quotes and skips rules and blank lines", () => {
    expect(parseMarkdown("> a\n> b\n\n---\n")).toEqual([{ t: "quote", inl: [{ t: "text", v: "a b" }] }]);
  });
  it("terminates on arbitrary markdown-ish input", () => {
    const chars = ["#", "#", " ", "\n", "\n", "-", "*", "+", ">", "`", "```", "1.", "_", "[", "]", "(", ")", "a", "b", "\t", "  ", "http://x"];
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let n = 0; n < 500; n++) {
      let s = "";
      for (let k = Math.floor(rand() * 80); k > 0; k--) s += chars[Math.floor(rand() * chars.length)];
      expect(Array.isArray(parseMarkdown(s)), JSON.stringify(s)).toBe(true);
    }
  });
});

describe("inline", () => {
  it("parses code, bold, italics and links", () => {
    expect(inline("a `c` **b** *i* _u_ [x](https://e.com) http://h.io")).toEqual([
      { t: "text", v: "a " },
      { t: "code", v: "c" },
      { t: "text", v: " " },
      { t: "strong", v: "b" },
      { t: "text", v: " " },
      { t: "em", v: "i" },
      { t: "text", v: " " },
      { t: "em", v: "u" },
      { t: "text", v: " " },
      { t: "link", text: "x", href: "https://e.com" },
      { t: "text", v: " " },
      { t: "link", text: "http://h.io", href: "http://h.io" },
    ]);
  });
  it("drops the href of javascript: and other unsafe links", () => {
    expect(inline("[click](javascript:alert(1))")[0]).toMatchObject({ t: "link", href: undefined });
    expect(inline("[x](JavaScript:alert)")[0]).toEqual({ t: "link", text: "x", href: undefined });
    expect(safeHref("data:text/html,x")).toBeUndefined();
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
  });
});
