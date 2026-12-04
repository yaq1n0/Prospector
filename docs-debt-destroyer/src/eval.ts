import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract } from "./extract";
import { judgeAll, type JudgeOptions, type Runner } from "./judge";
import type { Judgement } from "./types";

/** Human labels ("taste"), pinned to the commit the line numbers refer to. */
export interface Gold {
  ref: string;
  items: { file: string; line: number; label: "keep" | "delete"; note?: string }[];
}

/** Over-delete by design: a wrong delete is cheap (the code is the source of truth), so it costs no more than a missed one. */
export const WRONG_DELETE_WEIGHT = 1;

export interface Score {
  n: number;
  agree: number;
  wrongDelete: number;
  missedDelete: number;
  loss: number;
  cost: number;
}

export function score(gold: Gold["items"], js: Judgement[]): Score {
  const at = new Map(js.map((j) => [`${j.file}:${j.line}`, j]));
  let agree = 0;
  let wrongDelete = 0;
  let missedDelete = 0;
  for (const g of gold) {
    const j = at.get(`${g.file}:${g.line}`);
    const del = !j || j.verdict === "delete";
    if (del === (g.label === "delete")) agree++;
    else if (del) wrongDelete++;
    else missedDelete++;
  }
  const cost = js.reduce((s, j) => s + j.cost, 0);
  return { n: gold.length, agree, wrongDelete, missedDelete, loss: WRONG_DELETE_WEIGHT * wrongDelete + missedDelete, cost };
}

/** Share of items whose keep/delete outcome differs between any two reps. */
export function flipRate(reps: Judgement[][]): number {
  if (reps.length < 2) return 0;
  const del = reps.map((r) => new Map(r.map((j) => [j.id, j.verdict === "delete"])));
  const ids = [...del[0].keys()];
  return ids.filter((id) => new Set(del.map((d) => d.get(id))).size > 1).length / Math.max(1, ids.length);
}

export async function evaluate(repo: string, gold: Gold, o: Omit<JudgeOptions, "repo">, run: Runner, reps: number, log: (msg: string) => void = () => {}) {
  const dir = join(mkdtempSync(join(tmpdir(), "ddd-eval-")), "tree");
  execFileSync("git", ["worktree", "add", "--detach", "-q", dir, gold.ref], { cwd: repo });
  try {
    const want = new Set(gold.items.map((g) => `${g.file}:${g.line}`));
    const files = new Set(gold.items.map((g) => g.file));
    const items = extract(dir, (f) => files.has(f)).filter((i) => want.has(`${i.file}:${i.line}`));
    const missing = gold.items.filter((g) => !items.some((i) => i.file === g.file && i.line === g.line));
    if (missing.length) throw new Error(`gold items not found at ${gold.ref}: ${missing.map((m) => `${m.file}:${m.line}`).join(", ")}`);
    const runs: Judgement[][] = [];
    for (let r = 0; r < reps; r++) {
      runs.push(await judgeAll(items, { ...o, repo: dir }, run));
      log(`rep ${r + 1}/${reps} done`);
    }
    const scores = runs.map((js) => score(gold.items, js));
    const perItem = gold.items.map((g) => ({
      ...g,
      verdicts: runs.map((js) => js.find((j) => j.file === g.file && j.line === g.line)!).map((j) => ({ verdict: j.verdict, votes: j.votes, why: j.why })),
    }));
    return { scores, flipRate: flipRate(runs), costPerItem: scores.reduce((s, x) => s + x.cost, 0) / (reps * items.length), perItem };
  } finally {
    execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: repo });
  }
}

export const loadGold = (path: string): Gold => JSON.parse(readFileSync(path, "utf8"));
