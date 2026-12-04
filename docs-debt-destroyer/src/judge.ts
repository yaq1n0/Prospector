import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Item, Judgement, Verdict } from "./types";

export const DEFAULT_PROMPT = join(dirname(fileURLToPath(import.meta.url)), "../prompts/judge.md");

export interface JudgeOptions {
  /** Repo the judge searches (its cwd). */
  repo: string;
  /** Prompt template: {{where}}, {{item}}, {{summarize}}. */
  template: string;
  model: string;
  /** Calls to `model` per item; majority wins, a tie deletes (the bias). */
  votes: number;
  /** If set, a delete from `model` is only final when this model also says delete. */
  confirm?: string;
  parallel: number;
}

/** Runs one prompt; returns the model's reply text and its cost. */
export type Runner = (model: string, prompt: string, cwd: string) => Promise<{ text: string; cost: number }>;

export const canSummarize = (it: Item) => it.kind === "md" || it.text.split("\n").length >= 3;

export function renderPrompt(template: string, it: Item): string {
  const item =
    it.kind === "md" ? `<section>\n${it.text.trim()}\n</section>` : `<comment>\n${it.text}\n</comment>\n\n<code_after>\n${it.context}\n</code_after>`;
  const summarize = canSummarize(it)
    ? `If only part of the text earns its place, answer "summarize" and put just that part in "summary", in the original wording, as ${it.kind === "md" ? "markdown without the heading line" : "plain text without comment markers (no //, /*, *)"}.`
    : `"summarize" is not available for this item: answer keep or delete.`;
  return template
    .replaceAll("{{where}}", it.kind === "md" ? `a section of ${it.file}` : `a comment in ${it.file} at line ${it.line}`)
    .replaceAll("{{item}}", item)
    .replaceAll("{{summarize}}", summarize);
}

export function parseReply(text: string): { verdict: Verdict; summary?: string; why?: string } | null {
  try {
    const j = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "");
    if (!["keep", "delete", "summarize"].includes(j.verdict)) return null;
    return { verdict: j.verdict, summary: typeof j.summary === "string" ? j.summary.trim() : undefined, why: j.why };
  } catch {
    return null;
  }
}

export async function judgeItem(it: Item, o: JudgeOptions, run: Runner): Promise<Judgement> {
  const base = { id: it.id, file: it.file, line: it.line };
  if (it.narration) return { ...base, verdict: "delete", why: "narration", votes: [], cost: 0 };
  const prompt = renderPrompt(o.template, it);
  let cost = 0;
  let errors = 0;
  const ask = async (model: string) => {
    const r = await run(model, prompt, o.repo).catch(() => ({ text: "", cost: 0 }));
    cost += r.cost;
    const p = parseReply(r.text);
    if (!p) errors++;
    return p ?? { verdict: "delete" as Verdict, why: "unparseable reply" }; // bias: unparseable deletes
  };

  const screen = await Promise.all(Array.from({ length: o.votes }, () => ask(o.model)));
  const kept = screen.filter((v) => v.verdict !== "delete");
  let final =
    kept.length > o.votes / 2
      ? kept.filter((v) => v.verdict === "summarize").length > kept.length / 2
        ? kept.find((v) => v.verdict === "summarize")!
        : kept[0]
      : screen.find((v) => v.verdict === "delete")!;
  const votes = screen.map((v) => v.verdict);
  if (final.verdict === "delete" && o.confirm) {
    final = await ask(o.confirm);
    votes.push(final.verdict);
  }

  let verdict = final.verdict;
  let summary = verdict === "summarize" ? final.summary : undefined;
  if (verdict === "summarize" && (!canSummarize(it) || !summary || summary.length >= it.text.length * 0.85)) {
    verdict = "keep";
    summary = undefined;
  }
  return { ...base, verdict, summary, why: final.why, votes, cost, ...(errors ? { error: `${errors} unparseable` } : {}) };
}

async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>, onDone?: (done: number) => void): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (next < xs.length) {
        const i = next++;
        out[i] = await f(xs[i]);
        onDone?.(++done);
      }
    }),
  );
  return out;
}

export const judgeAll = (items: Item[], o: JudgeOptions, run: Runner, onDone?: (done: number) => void) =>
  pool(items, o.parallel, (it) => judgeItem(it, o, run), onDone);

export const loadTemplate = (path = DEFAULT_PROMPT) => readFileSync(path, "utf8");

/**
 * Headless Claude Code with read-only search tools. --safe-mode keeps the user's and the repo's
 * CLAUDE.md/AGENTS.md out of the judge's context (--bare would too, but it needs an API key).
 */
export const claudeRunner: Runner = (model, prompt, cwd) =>
  new Promise((done) => {
    const c = spawn(
      "claude",
      [
        "-p",
        "--safe-mode",
        "--model",
        model,
        "--output-format",
        "json",
        "--max-turns",
        "6",
        "--no-session-persistence",
        "--allowedTools",
        "Read,Grep,Glob,Bash(git log:*)",
        "--disallowedTools",
        "Write,Edit,NotebookEdit,WebFetch,WebSearch,Agent",
      ],
      { cwd, stdio: ["pipe", "pipe", "ignore"] },
    );
    let s = "";
    const t = setTimeout(() => c.kill(), 180_000);
    c.stdout.on("data", (d) => (s += d));
    c.on("error", () => (clearTimeout(t), done({ text: "", cost: 0 })));
    c.on("close", () => {
      clearTimeout(t);
      try {
        const j = JSON.parse(s);
        done({ text: String(j.result ?? ""), cost: Number(j.total_cost_usd ?? 0) });
      } catch {
        done({ text: "", cost: 0 });
      }
    });
    c.stdin.end(prompt);
  });
