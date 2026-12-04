import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyToText } from "./apply";
import { flipRate, score } from "./eval";
import { extract, extractFile } from "./extract";
import { judgeItem, parseReply, renderPrompt, type JudgeOptions, type Runner } from "./judge";
import type { Item, Judgement, Verdict } from "./types";

const TS = `#!/usr/bin/env node
// a header line
// continues here
const a = 1; // trailing note
// @ts-expect-error directive
/** Block doc. */
function f() {}
// previously used a loop
`;

describe("extract", () => {
  const items = extractFile("x.ts", TS);

  it("merges adjacent own-line comments, keeps trailing ones separate, skips directives", () => {
    expect(items.map((i) => i.text)).toEqual(["// a header line\n// continues here", "// trailing note", "/** Block doc. */", "// previously used a loop"]);
    expect(items[0].line).toBe(2);
  });

  it("flags narration and gives comments the code after them as context", () => {
    expect(items.map((i) => i.narration)).toEqual([false, false, false, true]);
    expect(items[2].context).toContain("function f() {}");
  });

  it("splits markdown at headings and skips front matter", () => {
    const md = extractFile("a.md", "---\nname: x\n---\n# Title\n\nIntro.\n\n## One\n\nBody.\n");
    expect(md.map((i) => i.text.split("\n")[0])).toEqual(["# Title", "## One"]);
  });

  it("finds CSS, YAML and JSONC comments", () => {
    expect(extractFile("a.css", "a { color: red; } /* why red */").map((i) => i.text)).toEqual(["/* why red */"]);
    expect(extractFile("a.yml", "# one\n# two\nkey: v # tail\n").map((i) => i.text)).toEqual(["# one\n# two", "# tail"]);
    expect(extractFile("a.jsonc", '{\n  // why\n  "a": 1\n}').map((i) => i.text)).toEqual(["// why"]);
  });

  it("respects .dddignore and skips symlinks and untracked files", () => {
    const repo = mkdtempSync(join(tmpdir(), "ddd-x-"));
    const git = (...a: string[]) => execFileSync("git", a, { cwd: repo });
    git("init", "-q");
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "a.ts"), "// kept\nconst a = 1;\n");
    writeFileSync(join(repo, "docs/b.md"), "# B\n\nText.\n");
    writeFileSync(join(repo, "c.ts"), "// untracked\n");
    symlinkSync("a.ts", join(repo, "link.ts"));
    writeFileSync(join(repo, ".dddignore"), "docs/\n");
    git("add", "a.ts", "docs/b.md", "link.ts", ".dddignore");
    expect(extract(repo).map((i) => i.file)).toEqual(["a.ts"]);
  });
});

describe("apply", () => {
  const items = extractFile("x.ts", TS);
  const j = (i: Item, verdict: Verdict, summary?: string): { item: Item; j: Judgement } => ({
    item: i,
    j: { id: i.id, file: i.file, line: i.line, verdict, summary, votes: [verdict], cost: 0 },
  });

  it("removes whole-line and trailing comments cleanly and leaves code alone", () => {
    const r = applyToText(TS, [j(items[0], "delete"), j(items[1], "delete"), j(items[2], "keep")]);
    expect(r.text).toBe(`#!/usr/bin/env node\nconst a = 1;\n// @ts-expect-error directive\n/** Block doc. */\nfunction f() {}\n// previously used a loop\n`);
    expect(r.applied).toBe(2);
  });

  it("rewrites a summary in the original comment style", () => {
    const src = "  /**\n   * One.\n   * Two.\n   * Three.\n   */\n  x();\n";
    const [doc] = extractFile("y.ts", src);
    expect(applyToText(src, [j(doc, "summarize", "Two.")]).text).toBe("  /** Two. */\n  x();\n");
  });

  it("skips items whose text changed since the scan", () => {
    const r = applyToText(TS.replace("trailing note", "edited note"), [j(items[1], "delete")]);
    expect(r).toMatchObject({ applied: 0, stale: 1 });
  });

  it("keeps a markdown file's title when its first section is deleted", () => {
    const md = "# Title\n\nIntro.\n\n## One\n\nBody.\n";
    const [first, second] = extractFile("a.md", md);
    expect(applyToText(md, [j(first, "delete"), j(second, "summarize", "Short.")]).text).toBe("# Title\n\n## One\n\nShort.\n\n");
  });
});

describe("judge", () => {
  const [item] = extractFile("x.ts", "/**\n * a\n * b\n * c\n */\nconst x = 1;\n");
  const opts = (o: Partial<JudgeOptions> = {}): JudgeOptions => ({
    repo: ".",
    template: "{{where}}|{{item}}|{{summarize}}",
    model: "haiku",
    votes: 1,
    parallel: 1,
    ...o,
  });
  /** Replies from a script per model, in order. */
  const scripted = (replies: Record<string, string[]>): Runner & { calls: string[] } => {
    const calls: string[] = [];
    const run: Runner = async (model) => {
      calls.push(model);
      return { text: replies[model].shift() ?? "", cost: 0.01 };
    };
    return Object.assign(run, { calls });
  };
  const v = (verdict: string, summary?: string) => JSON.stringify({ verdict, summary, why: "w" });

  it("renders the item into the template", () => {
    const p = renderPrompt(opts().template, item);
    expect(p).toContain("a comment in x.ts at line 1");
    expect(p).toContain("<code_after>\nconst x = 1;");
    expect(p).toContain('answer "summarize"');
  });

  it("parses JSON replies, even wrapped in prose; rejects anything else", () => {
    expect(parseReply('Sure: {"verdict":"keep","why":"x"}')).toMatchObject({ verdict: "keep" });
    expect(parseReply('{"verdict":"maybe"}')).toBeNull();
    expect(parseReply("no json")).toBeNull();
  });

  it("majority of votes decides; an unparseable reply counts as delete", async () => {
    expect((await judgeItem(item, opts({ votes: 3 }), scripted({ haiku: [v("keep"), "junk", v("keep")] }))).verdict).toBe("keep");
    const j = await judgeItem(item, opts({ votes: 3 }), scripted({ haiku: [v("delete"), "junk", v("keep")] }));
    expect(j).toMatchObject({ verdict: "delete", votes: ["delete", "delete", "keep"], error: "1 unparseable" });
  });

  it("a confirming model must agree before a delete is final, and is only asked about deletes", async () => {
    const run = scripted({ haiku: [v("delete"), v("keep")], sonnet: [v("keep")] });
    expect((await judgeItem(item, opts({ confirm: "sonnet" }), run)).verdict).toBe("keep");
    expect((await judgeItem(item, opts({ confirm: "sonnet" }), run)).verdict).toBe("keep");
    expect(run.calls).toEqual(["haiku", "sonnet", "haiku"]);
  });

  it("drops a summary that isn't shorter, and never calls the judge for narration", async () => {
    expect((await judgeItem(item, opts(), scripted({ haiku: [v("summarize", item.text)] }))).verdict).toBe("keep");
    const run = scripted({ haiku: [] });
    expect((await judgeItem({ ...item, narration: true }, opts(), run)).verdict).toBe("delete");
    expect(run.calls).toEqual([]);
  });
});

describe("eval", () => {
  const js = (verdicts: Verdict[]): Judgement[] => verdicts.map((verdict, k) => ({ id: `i${k}`, file: "f", line: k, verdict, votes: [verdict], cost: 0.01 }));
  const gold = [
    { file: "f", line: 0, label: "keep" as const },
    { file: "f", line: 1, label: "delete" as const },
    { file: "f", line: 2, label: "keep" as const },
  ];

  it("weighs a wrong delete above a missed one; summarize counts as keep", () => {
    expect(score(gold, js(["delete", "keep", "summarize"]))).toMatchObject({ agree: 1, wrongDelete: 1, missedDelete: 1, loss: 4 });
  });

  it("flip rate is the share of items whose keep/delete outcome differs between reps", () => {
    expect(flipRate([js(["keep", "delete", "keep"]), js(["summarize", "keep", "keep"])])).toBeCloseTo(1 / 3);
  });
});
