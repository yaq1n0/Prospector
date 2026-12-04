// pnpm ddd <command>   (see USAGE)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyAll } from "./apply";
import { evaluate, loadGold } from "./eval";
import { extract } from "./extract";
import { claudeRunner, DEFAULT_PROMPT, judgeAll, loadTemplate, type JudgeOptions } from "./judge";
import type { Judgement } from "./types";

const DEFAULT_GOLD = join(dirname(fileURLToPath(import.meta.url)), "../eval/gold.json");

const USAGE = `usage: pnpm ddd <command> [options]          (run from the repo to clean; respects .dddignore)
  list [--only <prefix>]          items that would be judged, by file
  scan [--only <prefix>]          judge every item; writes .ddd/scan-<time>.jsonl
  apply <scan.jsonl>              delete/summarize in the working tree (review with git diff, commit yourself)
  eval [--gold <path>] [--reps 2] score the judge against human labels (default eval/gold.json)
judge options (scan, eval):
  --model haiku   --votes 1   --confirm <model> (a delete must also be a delete from this model)
  --prompt <path> (default prompts/judge.md)   --parallel 8`;

function opts(argv: string[]) {
  const pos: string[] = [];
  const o: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++)
    if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[++i] ?? "";
    else pos.push(argv[i]);
  return { pos, o };
}

const die = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};

function judgeOptions(o: Record<string, string>, repo: string): JudgeOptions {
  const int = (k: string, d: number) => {
    const n = o[k] === undefined ? d : Number(o[k]);
    return Number.isInteger(n) && n > 0 ? n : die(`--${k} must be a positive whole number`);
  };
  return {
    repo,
    template: loadTemplate(o.prompt ? resolve(o.prompt) : DEFAULT_PROMPT),
    model: o.model ?? "haiku",
    votes: int("votes", 1),
    confirm: o.confirm,
    parallel: int("parallel", 8),
  };
}

const progress = (total: number) => (done: number) => {
  if (done % 20 === 0 || done === total) process.stderr.write(`${done}/${total}\n`);
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  const { pos, o } = opts(rest);
  const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const only = o.only ? (f: string) => f.startsWith(o.only) : undefined;

  switch (cmd) {
    case "list": {
      const items = extract(repo, only);
      const by: Record<string, number> = {};
      for (const i of items) by[i.file] = (by[i.file] ?? 0) + 1;
      for (const [f, n] of Object.entries(by)) console.log(`${String(n).padStart(4)}  ${f}`);
      console.log(`${String(items.length).padStart(4)}  items`);
      break;
    }
    case "scan": {
      const items = extract(repo, only);
      const js = await judgeAll(items, judgeOptions(o, repo), claudeRunner, progress(items.length));
      mkdirSync(join(repo, ".ddd"), { recursive: true });
      const out = join(repo, ".ddd", `scan-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
      // items travel with their judgements so apply can check the text is unchanged
      writeFileSync(out, js.map((j, k) => JSON.stringify({ ...j, item: items[k] })).join("\n") + "\n");
      const n = (v: string) => js.filter((j) => j.verdict === v).length;
      console.log(`keep ${n("keep")}  delete ${n("delete")}  summarize ${n("summarize")}  cost $${js.reduce((s, j) => s + j.cost, 0).toFixed(2)}`);
      console.log(`wrote ${out}. Next: pnpm ddd apply ${out}`);
      break;
    }
    case "apply": {
      const f = pos[0] ?? die("usage: pnpm ddd apply <scan.jsonl>");
      const rows = readFileSync(f, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Judgement & { item: never });
      const report = applyAll(
        repo,
        rows.map((r) => r.item),
        rows,
      );
      for (const r of report) console.log(`${r.file}: ${r.applied} changed${r.stale ? `, ${r.stale} skipped (text changed since scan)` : ""}`);
      console.log("Review with git diff; commit when happy.");
      break;
    }
    case "eval": {
      const gold = loadGold(o.gold ? resolve(o.gold) : DEFAULT_GOLD);
      const reps = Number(o.reps ?? 2);
      const { repo: _, ...jo } = judgeOptions(o, repo);
      const r = await evaluate(repo, gold, jo, claudeRunner, reps, (m) => console.error(m));
      for (const [k, s] of r.scores.entries())
        console.log(
          `rep ${k + 1}: agree ${s.agree}/${s.n}  wrong deletes ${s.wrongDelete}  missed deletes ${s.missedDelete}  loss ${s.loss}  $${s.cost.toFixed(3)}`,
        );
      console.log(`flip rate ${(r.flipRate * 100).toFixed(0)}%  cost/item $${r.costPerItem.toFixed(4)}`);
      for (const p of r.perItem.filter((p) => p.verdicts.some((v) => (v.verdict === "delete") !== (p.label === "delete"))))
        console.log(`  miss  ${p.file}:${p.line}  gold ${p.label}  got ${p.verdicts.map((v) => v.verdict).join("/")}  (${p.verdicts[0].why ?? ""})`);
      mkdirSync(join(repo, ".ddd"), { recursive: true });
      const out = join(repo, ".ddd", `eval-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(out, JSON.stringify({ options: { ...jo, template: o.prompt ?? "default" }, ...r }, null, 1) + "\n");
      console.log(`wrote ${out}`);
      break;
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(2);
  }
}

main().catch((e) => die((e as Error).message));
