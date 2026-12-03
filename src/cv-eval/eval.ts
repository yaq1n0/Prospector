// CV evaluation: LLM screeners compare CV versions head to head on the candidate's own ledger postings.
// Method (what held up in practice): pairwise in both orders (absolute scores barely move, so they never decide);
// Haiku screens, Sonnet decides (they agree on winners, not on effect sizes); controls set the bar a change must clear
// (an identical copy must tie, a generic filler line measures the "more content" bias, a repeated keyword must earn nothing);
// winners are re-checked on held-out jobs. CV versions are JSON Resume files rendered to markdown (text.ts).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../ledger";
import { cvToMarkdown, elements, removeAt, type Resume } from "./text";

export const MODELS = { screen: "haiku", decide: "sonnet" } as const;
/** A change must beat the filler control's net by this much (Sonnet) to count. */
export const MARGIN = 0.15;
/** Bars used before `controls` has been run (measured 2026-12: filler line Haiku +0.25, Sonnet +0.10). */
export const DEFAULT_FLOORS = { haiku: 0.25, sonnet: 0.1 };
/** Haiku net at or below this is a clear loss: no need to spend Sonnet calls. */
export const HAIKU_CLEAR_LOSS = -0.5;

const PROMPTS = join(dirname(fileURLToPath(import.meta.url)), "prompts");

export function workDir(): string {
  return process.env.CV_EVAL_DIR ? resolve(process.env.CV_EVAL_DIR) : resolve(REPO_ROOT, ".local/refine/cv-eval");
}
const p = (...parts: string[]) => join(workDir(), ...parts);

// ---------- variants ----------

export function variantPath(name: string): string {
  return p("variants", `${name}.json`);
}

export function loadVariant(name: string): Resume {
  const f = variantPath(name);
  if (!existsSync(f)) throw new Error(`no variant ${name} (${f}); run \`pnpm cv-eval init\` or create it`);
  return JSON.parse(readFileSync(f, "utf8"));
}

/** Write variants/<name>.json and its rendered markdown (<name>.md, for reading; the JSON is the source). */
export function saveVariant(name: string, cv: Resume): void {
  mkdirSync(p("variants"), { recursive: true });
  writeFileSync(variantPath(name), JSON.stringify(cv, null, 2) + "\n");
  writeFileSync(p("variants", `${name}.md`), cvToMarkdown(cv));
}

/** The markdown screeners see; also refreshes variants/<name>.md so hand-edited variants stay readable. */
export function variantText(name: string): string {
  const md = cvToMarkdown(loadVariant(name));
  writeFileSync(p("variants", `${name}.md`), md);
  return md;
}

export function listVariants(): string[] {
  return existsSync(p("variants"))
    ? readdirSync(p("variants"))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
    : [];
}

// ---------- jobs ----------

/** eval tunes, holdout confirms; any other group (e.g. "off" for off-target roles, "remote" for edited copies) is hand-made and only used by `score`. */
export type Group = string;
export interface JobEntry {
  k: string;
  id: string;
  company: string;
  role: string;
  fit?: number;
  group: Group;
}

export function loadJobs(): JobEntry[] {
  const f = p("jobs", "manifest.json");
  if (!existsSync(f)) throw new Error("no job set yet: run `pnpm cv-eval jobs`");
  return JSON.parse(readFileSync(f, "utf8"));
}

export function selectJobs(all: JobEntry[], sel: string): JobEntry[] {
  if (sel === "all") return all;
  const groups = sel.split(",");
  const out = all.filter((j) => groups.includes(j.group) || groups.includes(j.k));
  if (!out.length) throw new Error(`no jobs in group or with key: ${sel}`);
  return out;
}

export function writeJobs(jobs: (JobEntry & { location?: string; text: string })[]): void {
  mkdirSync(p("jobs"), { recursive: true });
  for (const j of jobs) {
    writeFileSync(p("jobs", `${j.k}.md`), `Company: ${j.company}\nTitle: ${j.role}\nLocation: ${j.location ?? "unknown"}\n\n${j.text}\n`);
  }
  writeFileSync(
    p("jobs", "manifest.json"),
    JSON.stringify(
      jobs.map(({ k, id, company, role, fit, group }) => ({ k, id, company, role, fit, group })),
      null,
      1,
    ) + "\n",
  );
}

const jobText = (k: string) => readFileSync(p("jobs", `${k}.md`), "utf8");

// ---------- judging ----------

/** Runs one screening prompt and returns the parsed JSON reply (null if the model never produced valid JSON). */
export type Judge = (model: string, prompt: string) => Promise<Record<string, unknown> | null>;

let active = 0;
const waiting: (() => void)[] = [];
const PAR = Math.min(24, Math.max(1, Number(process.env.CV_EVAL_PAR) || 16)); // more than ~24 parallel CLI calls time out
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= PAR) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

/** Empty dir to run the judge in, so no project CLAUDE.md / AGENTS.md is picked up. */
let judgeCwd: string | undefined;

/**
 * Claude Code CLI as the judge: no tools, no MCP servers, no session, a minimal system prompt, JSON-only reply, run from
 * an empty temp dir. With ANTHROPIC_API_KEY set it also runs --bare (skips user CLAUDE.md, memory, hooks); with OAuth
 * login it can't, so user-level instructions may still load: the controls catch it if that biases the judge.
 */
export const claudeJudge: Judge = (model, prompt) =>
  limited(async () => {
    judgeCwd ??= mkdtempSync(join(tmpdir(), "cv-eval-judge-"));
    for (let attempt = 0; attempt < 3; attempt++) {
      const out = await new Promise<string>((done) => {
        const c = spawn(
          "claude",
          [
            "-p",
            ...(process.env.ANTHROPIC_API_KEY ? ["--bare"] : []),
            "--model",
            model,
            "--no-session-persistence",
            "--strict-mcp-config",
            "--system-prompt",
            "You are a screening model. Follow the user's instructions exactly.",
            "--disallowedTools",
            "Bash,Read,Write,Edit,WebFetch,WebSearch,Agent,Glob,Grep",
          ],
          { cwd: judgeCwd, stdio: ["pipe", "pipe", "ignore"] },
        );
        let s = "";
        const t = setTimeout(() => c.kill(), 240_000);
        c.stdout.on("data", (d) => (s += d));
        c.on("close", () => (clearTimeout(t), done(s)));
        c.on("error", () => (clearTimeout(t), done("")));
        c.stdin.end(prompt);
      });
      try {
        return JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] ?? "");
      } catch {
        // retry
      }
    }
    return null;
  });

/** Cache keyed by the exact model + prompt (+ repeat tag), so edited variants or jobs never reuse stale results. */
async function cached(judge: Judge, model: string, prompt: string, rep: string): Promise<Record<string, unknown> | null> {
  const key = createHash("sha256").update(`${model}\n${rep}\n${prompt}`).digest("hex").slice(0, 24);
  const f = p("cache", model, `${key}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  const r = await judge(model, prompt);
  if (r) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify(r));
  }
  return r;
}

const prompt = (name: string, vars: Record<string, string>) =>
  Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, v), readFileSync(join(PROMPTS, `${name}.md`), "utf8"));

// ---------- pairwise ----------

export interface PairResult {
  model: string;
  base: string;
  variant: string;
  jobs: number;
  wins: number;
  losses: number;
  ties: number;
  failed: number;
  /** (variant wins - base wins) / comparisons, -1..1 */
  net: number;
}

/** Variant vs base on each job, in both orders (A/B position bias cancels out). */
export async function pair(judge: Judge, model: string, base: string, variant: string, jobs: JobEntry[], rep = ""): Promise<PairResult> {
  const [tb, tv] = [variantText(base), variantText(variant)];
  const calls = jobs.flatMap((j) =>
    [true, false].map(async (variantIsA) => {
      const r = await cached(judge, model, prompt("pairwise", { JOB: jobText(j.k), CV_A: variantIsA ? tv : tb, CV_B: variantIsA ? tb : tv }), rep);
      const w = r?.winner;
      if (w !== "A" && w !== "B" && w !== "tie") return "failed";
      return w === "tie" ? "tie" : (w === "A") === variantIsA ? "win" : "loss";
    }),
  );
  const out = await Promise.all(calls);
  const n = (v: string) => out.filter((o) => o === v).length;
  const [wins, losses, ties, failed] = ["win", "loss", "tie", "failed"].map(n);
  const res = { model, base, variant, jobs: jobs.length, wins, losses, ties, failed, net: round((wins - losses) / (wins + losses + ties || 1)) };
  log({ kind: "pair", rep: rep || undefined, ...res });
  if (failed > out.length / 4) {
    throw new Error(
      `${failed}/${out.length} ${model} calls failed for ${variant} vs ${base}: is \`claude\` installed and logged in? Re-run; finished calls are cached.`,
    );
  }
  return res;
}

const round = (x: number) => Math.round(x * 100) / 100;

// ---------- decisions ----------

export type Verdict = "accept" | "reject" | "noise";
export interface Decision {
  variant: string;
  verdict: Verdict;
  why: string;
  results: PairResult[];
}

export function floors(): { haiku: number; sonnet: number; measured: boolean } {
  const f = p("controls.json");
  if (!existsSync(f)) return { ...DEFAULT_FLOORS, measured: false };
  const c = JSON.parse(readFileSync(f, "utf8"));
  return { haiku: c.haiku, sonnet: c.sonnet, measured: true };
}

/**
 * Haiku screen on the eval jobs; a clear Haiku loss stops there. Otherwise Sonnet on the eval jobs decides:
 * accept = beats the filler bar by MARGIN and isn't worse on held-out jobs; reject = loses by as much; else noise.
 */
export async function decide(judge: Judge, base: string, variant: string, rep = ""): Promise<Decision> {
  const all = loadJobs();
  const evalJobs = selectJobs(all, "eval");
  const bar = floors().sonnet + MARGIN;
  const results: PairResult[] = [];
  const done = (verdict: Verdict, why: string): Decision => {
    log({ kind: "decision", base, variant, verdict, why });
    return { variant, verdict, why, results };
  };
  const h = await pair(judge, MODELS.screen, base, variant, evalJobs, rep);
  results.push(h);
  if (h.net <= HAIKU_CLEAR_LOSS) return done("reject", `haiku ${fmt(h.net)} on eval: clear loss`);
  const s = await pair(judge, MODELS.decide, base, variant, evalJobs, rep);
  results.push(s);
  if (s.net <= -bar) return done("reject", `sonnet ${fmt(s.net)} on eval (bar ${fmt(-bar)})`);
  if (s.net < bar) return done("noise", `sonnet ${fmt(s.net)} on eval, inside ±${bar.toFixed(2)}`);
  const holdout = all.filter((j) => j.group === "holdout");
  if (!holdout.length) return done("accept", `sonnet ${fmt(s.net)} on eval (no held-out jobs to confirm)`);
  const ho = await pair(judge, MODELS.decide, base, variant, holdout, rep);
  results.push(ho);
  return ho.net >= 0
    ? done("accept", `sonnet ${fmt(s.net)} on eval, ${fmt(ho.net)} held out`)
    : done("noise", `sonnet ${fmt(s.net)} on eval but ${fmt(ho.net)} held out`);
}

const fmt = (x: number) => (x > 0 ? "+" : "") + x.toFixed(2);

// ---------- controls ----------

export const FILLER = "Took part in agile ceremonies including daily stand-ups, sprint planning and retrospectives.";

/** ctl-copy (identical), ctl-filler (generic bullet added), ctl-repeat (an existing skill keyword repeated). */
export function makeControls(base: string): string[] {
  const cv = loadVariant(base);
  const filler = structuredClone(cv);
  const target = filler.work?.[0] ?? filler.projects?.[0];
  if (!target) throw new Error("controls need at least one work or project entry");
  target.highlights = [...(target.highlights ?? []), FILLER];
  const repeat = structuredClone(cv);
  const kw = repeat.skills?.[0]?.keywords?.[0];
  if (kw) repeat.skills.at(-1).keywords.push(kw); // no skills: ctl-repeat stays an identical copy
  saveVariant("ctl-copy", cv);
  saveVariant("ctl-filler", filler);
  saveVariant("ctl-repeat", repeat);
  return ["ctl-copy", "ctl-filler", "ctl-repeat"];
}

export interface ControlsReport {
  base: string;
  haiku: number;
  sonnet: number;
  warnings: string[];
  results: PairResult[];
}

/** Runs the three controls with both models on the eval jobs; saves each model's filler net as its bar. */
export async function runControls(judge: Judge, base: string): Promise<ControlsReport> {
  const jobs = selectJobs(loadJobs(), "eval");
  const names = makeControls(base);
  const results = await Promise.all(names.flatMap((v) => [MODELS.screen, MODELS.decide].map((m) => pair(judge, m, base, v, jobs))));
  const get = (v: string, m: string) => results.find((r) => r.variant === v && r.model === m)!;
  const warnings: string[] = [];
  const bars = { haiku: Math.max(0, get("ctl-filler", "haiku").net), sonnet: Math.max(0, get("ctl-filler", "sonnet").net) };
  for (const m of [MODELS.screen, MODELS.decide]) {
    const c = get("ctl-copy", m);
    if (c.ties < 0.9 * (c.wins + c.losses + c.ties))
      warnings.push(`${m}: identical copy did not tie (${c.wins}/${c.losses}/${c.ties}): the judge is noisy or position-biased`);
    const r = get("ctl-repeat", m);
    if (Math.abs(r.net) > bars[m]) warnings.push(`${m}: a repeated keyword moved the result (${fmt(r.net)}): keyword stuffing may be rewarded`);
    if (results.some((x) => x.model === m && x.failed)) warnings.push(`${m}: some calls failed; re-run to fill the cache`);
  }
  writeFileSync(p("controls.json"), JSON.stringify({ base, ...bars, at: new Date().toISOString() }, null, 1) + "\n");
  log({ kind: "controls", base, ...bars, warnings });
  return { base, ...bars, warnings, results };
}

// ---------- ablation ----------

export interface AblationRow {
  path: string;
  label: string;
  variant: string;
  decision: Decision;
}

/** Removes each element in turn. An element earns its place when removing it is a clear loss ("reject"). */
export async function ablate(judge: Judge, base: string, only?: string[]): Promise<AblationRow[]> {
  const cv = loadVariant(base);
  const els = elements(cv).filter((e) => !only || only.some((o) => e.path.startsWith(o)));
  const rows = els.map((e) => {
    const variant = `ab-${base}-${e.path.replace(/[^a-z0-9]+/gi, "-").replace(/-$/, "")}`;
    saveVariant(variant, removeAt(cv, e.path));
    return { ...e, variant };
  });
  return Promise.all(rows.map(async (r) => ({ ...r, decision: await decide(judge, base, r.variant) })));
}

// ---------- absolute score (outcome check, never a decision) ----------

export interface ScoreRow {
  variant: string;
  byGroup: Record<string, number>;
  advance: number;
  of: number;
}

export async function score(judge: Judge, variant: string, jobs: JobEntry[], rep = ""): Promise<ScoreRow> {
  const cv = variantText(variant);
  const rs = await Promise.all(jobs.map((j) => cached(judge, MODELS.decide, prompt("recruiter", { JOB: jobText(j.k), CV: cv }), rep).then((r) => ({ j, r }))));
  const byGroup: Record<string, number[]> = {};
  let advance = 0;
  for (const { j, r } of rs) {
    if (typeof r?.score !== "number") continue;
    (byGroup[j.group] ??= []).push(r.score);
    if (r.decision === "advance") advance++;
  }
  const means = Object.fromEntries(Object.entries(byGroup).map(([g, xs]) => [g, round(xs.reduce((a, b) => a + b, 0) / xs.length)]));
  const row = { variant, byGroup: means, advance, of: jobs.length };
  log({ kind: "score", rep: rep || undefined, ...row });
  return row;
}

// ---------- log ----------

function log(entry: Record<string, unknown>): void {
  mkdirSync(workDir(), { recursive: true });
  appendFileSync(p("results.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}
