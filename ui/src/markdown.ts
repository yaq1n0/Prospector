// Just enough markdown for agent-written research briefs: headings, lists, quotes, code blocks, bold/italic/code/links.
// Pure parser (string -> blocks); App.tsx renders the blocks. Every loop iteration consumes at least one line.

export type Inline =
  { t: "text"; v: string } | { t: "code"; v: string } | { t: "strong"; v: string } | { t: "em"; v: string } | { t: "link"; text: string; href?: string };

export type Block =
  | { t: "pre"; text: string }
  | { t: "h"; level: 4 | 5 | 6; inl: Inline[] }
  | { t: "list"; ordered: boolean; items: Inline[][] }
  | { t: "quote"; inl: Inline[] }
  | { t: "p"; inl: Inline[] };

const HEADING = /^(#{1,6})\s+(.*)/;
const ITEM = /^\s*([-*+]|\d+\.)\s/;
/** Paragraph continuation: any line that doesn't start a new block. Only valid headings count: `#1 priority` is text. */
const PARA_MORE = /^(?!\s*$|#{1,6}\s|>|```|\s*([-*+]|\d+\.)\s)/;

export function parseMarkdown(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.split("\n");
  let i = 0;
  const take = (re: RegExp) => {
    const block: string[] = [];
    while (i < lines.length && re.test(lines[i])) block.push(lines[i++]);
    return block;
  };
  while (i < lines.length) {
    const start = i;
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if (l.startsWith("```")) {
      const block: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```");) block.push(lines[i++]);
      i++; // closing fence (or past the end when unclosed)
      out.push({ t: "pre", text: block.join("\n") });
    } else if ((m = l.match(HEADING))) {
      out.push({ t: "h", level: ([4, 4, 5, 6, 6, 6] as const)[m[1].length - 1], inl: inline(m[2]) });
      i++;
    } else if (ITEM.test(l)) {
      const items: string[] = [];
      for (const x of take(/^\s*([-*+]|\d+\.)\s|^\s{2,}\S/)) {
        if (ITEM.test(x)) items.push(x.replace(/^\s*([-*+]|\d+\.)\s+/, ""));
        else items[items.length - 1] += " " + x.trim();
      }
      out.push({ t: "list", ordered: /^\s*\d+\./.test(l), items: items.map(inline) });
    } else if (l.startsWith(">")) {
      out.push({
        t: "quote",
        inl: inline(
          take(/^>/)
            .map((x) => x.replace(/^>\s?/, ""))
            .join(" "),
        ),
      });
    } else if (!l.trim() || /^(-{3,}|\*{3,})$/.test(l.trim())) {
      i++;
    } else {
      i++; // the first line always belongs to the paragraph, whatever it starts with
      out.push({ t: "p", inl: inline([l, ...take(PARA_MORE)].join(" ")) });
    }
    if (i <= start) i = start + 1; // belt and braces: never loop on the same line
  }
  return out;
}

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|(?<!\w)_[^_\s][^_]*_(?!\w)|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s)]+)/g;

export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  for (const t of s.split(INLINE)) {
    if (!t) continue;
    let m: RegExpMatchArray | null;
    if (t.startsWith("`") && t.endsWith("`") && t.length > 1) out.push({ t: "code", v: t.slice(1, -1) });
    else if (t.startsWith("**") && t.endsWith("**") && t.length > 4) out.push({ t: "strong", v: t.slice(2, -2) });
    else if ((m = t.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/))) out.push({ t: "link", text: m[1], href: safeHref(m[2]) });
    else if (/^https?:\/\//.test(t)) out.push({ t: "link", text: t, href: t });
    else if (/^([*_]).+\1$/.test(t)) out.push({ t: "em", v: t.slice(1, -1) });
    else out.push({ t: "text", v: t });
  }
  return out;
}

/** Only http(s) and mailto links get an href; javascript:, data: etc. render as plain text. */
export const safeHref = (h: string) => (/^(https?:|mailto:)/i.test(h) ? h : undefined);
