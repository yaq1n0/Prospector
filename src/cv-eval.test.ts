import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ablate, decide, type Judge, loadVariant, pair, runControls, saveVariant, writeJobs } from "./cv-eval/eval";
import { cvToMarkdown, elements, removeAt } from "./cv-eval/text";
import { REPO_ROOT } from "./ledger";

const sample = () => JSON.parse(readFileSync(join(REPO_ROOT, ".local.example/cv.json"), "utf8"));

describe("text", () => {
  it("renders JSON Resume as markdown a screener can read", () => {
    const md = cvToMarkdown(sample());
    expect(md).toContain("# Ada Example");
    expect(md).toContain("## Experience\n\n### Acme Widgets Ltd (2023-01 - Present)\nSoftware Engineer\n- Replace these");
    expect(md).toContain("**Languages:** TypeScript, Python");
  });

  it("lists every bullet, entry, skills row and section as removable", () => {
    const paths = elements(sample()).map((e) => e.path);
    expect(paths).toEqual(
      expect.arrayContaining(["basics.label", "basics.profiles", "work[0].highlights[0]", "projects[0]", "skills[0]", "education", "projects", "skills"]),
    );
  });

  it("removes by path without touching the original", () => {
    const cv = sample();
    expect(removeAt(cv, "work[0].highlights[0]").work[0].highlights).toEqual([]);
    expect(removeAt(cv, "projects").projects).toBeUndefined();
    expect(cv.work[0].highlights).toHaveLength(1);
    expect(() => removeAt(cv, "work[3].highlights[0]")).toThrow(/no such path/);
  });
});

describe("eval", () => {
  let calls: string[];
  /** Fake judge: prefers the CV containing `marker` (per model), else tie. */
  const judgeFor =
    (prefer: Record<string, string | undefined>): Judge =>
    async (model, prompt) => {
      calls.push(model);
      const a = prompt.split("<cv_a>")[1]?.split("</cv_a>")[0] ?? "";
      const b = prompt.split("<cv_b>")[1]?.split("</cv_b>")[0] ?? "";
      const m = prefer[model];
      const winner = m && a.includes(m) && !b.includes(m) ? "A" : m && b.includes(m) && !a.includes(m) ? "B" : "tie";
      return { winner, margin: "clear", reasons: [], cv_changes: [] };
    };

  beforeEach(() => {
    process.env.CV_EVAL_DIR = mkdtempSync(join(tmpdir(), "cv-eval-"));
    calls = [];
    const job = (k: string, group: "eval" | "holdout") => ({ k, id: `x:${k}`, company: "Acme", role: "Engineer", group, text: `posting ${k}` });
    writeJobs([job("j01", "eval"), job("j02", "eval"), job("j03", "holdout")]);
    const cv = sample();
    saveVariant("base", cv);
    cv.work[0].highlights.push("Built evals");
    saveVariant("better", cv);
  });

  it("pair counts both orders, so position can't decide", async () => {
    const r = await pair(judgeFor({ sonnet: "Built evals" }), "sonnet", "base", "better", [{ k: "j01", id: "", company: "", role: "", group: "eval" }]);
    expect(r).toMatchObject({ wins: 2, losses: 0, ties: 0, net: 1 });
  });

  it("caches by content: the same comparison costs nothing twice", async () => {
    const judge = judgeFor({ sonnet: "Built evals" });
    const jobs = [{ k: "j01", id: "", company: "", role: "", group: "eval" as const }];
    await pair(judge, "sonnet", "base", "better", jobs);
    await pair(judge, "sonnet", "base", "better", jobs);
    expect(calls).toHaveLength(2);
  });

  it("accepts a clear Sonnet win that holds on held-out jobs", async () => {
    const d = await decide(judgeFor({ haiku: "Built evals", sonnet: "Built evals" }), "base", "better");
    expect(d.verdict).toBe("accept");
    expect(d.results.map((r) => r.model)).toEqual(["haiku", "sonnet", "sonnet"]);
  });

  it("stops at Haiku on a clear loss (no Sonnet calls)", async () => {
    const d = await decide(judgeFor({ haiku: "Built evals" }), "better", "base");
    expect(d.verdict).toBe("reject");
    expect(calls.every((m) => m === "haiku")).toBe(true);
  });

  it("calls it noise when Sonnet sees no difference", async () => {
    const d = await decide(judgeFor({ haiku: "Built evals" }), "base", "better");
    expect(d.verdict).toBe("noise");
  });

  it("controls set the bar from the filler line and flag a judge that rewards repetition", async () => {
    const r = await runControls(judgeFor({ haiku: "agile ceremonies", sonnet: undefined }), "base");
    expect(r.haiku).toBe(1);
    expect(r.sonnet).toBe(0);
    expect(r.warnings).toEqual([]);
    expect(loadVariant("ctl-repeat").skills[0].keywords).toEqual(["TypeScript", "Python", "TypeScript"]);
  });

  it("ablation: an element whose removal loses earns its place", async () => {
    const rows = await ablate(judgeFor({ haiku: "Replace these", sonnet: "Replace these" }), "base", ["work[0].highlights"]);
    expect(rows).toHaveLength(1);
    expect(rows[0].decision.verdict).toBe("reject");
  });

  it("stops with an error instead of guessing when judge calls fail", async () => {
    await expect(decide(async () => null, "base", "better")).rejects.toThrow(/calls failed/);
  });

  it("writes jobs as readable markdown with a manifest", () => {
    expect(readFileSync(join(process.env.CV_EVAL_DIR!, "jobs/j01.md"), "utf8")).toBe("Company: Acme\nTitle: Engineer\nLocation: unknown\n\nposting j01\n");
  });
});
