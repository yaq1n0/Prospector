// pnpm cv-eval <command>   (see USAGE; method in src/cv-eval/eval.ts, loop in .agents/skills/refine/SKILL.md)
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchPostings } from "../.agents/skills/refine/scripts/postings";
import { die, parseArgs, printJson } from "./cli-util";
import { loadConfig, REPO_ROOT, skillData } from "./config";
import { readAll } from "./ledger";
import { cvToMarkdown, wordCount } from "./cv-eval/text";
import {
  ablate,
  claudeJudge,
  decide,
  floors,
  listVariants,
  loadJobs,
  loadVariant,
  MARGIN,
  runControls,
  saveVariant,
  score,
  selectJobs,
  variantPath,
  workDir,
  writeJobs,
  type JobEntry,
} from "./cv-eval/eval";

const USAGE = `usage: pnpm cv-eval <command>        work dir: ${workDir()}
Measures CV changes with LLM screeners (claude CLI) against your own ledger postings. CV versions ("variants") are
JSON Resume files in variants/<name>.json; screeners see them rendered as markdown (variants/<name>.md).

  init [--force]                 copy .local/cv.json (after cvRefreshCommand) to variants/base.json and original.json
  jobs [--eval 14] [--holdout 8] [--since YYYY-MM-DD]
                                 job set from the ledger, best fit first: eval jobs tune, held-out jobs confirm.
                                 --since keeps only postings published on or after that date (posted_at)
                                 Hand-made jobs (jobs/<k>.md + a manifest entry with any other group, e.g. "off"
                                 for off-target roles) are kept across runs and used only by score --jobs <group>
  new <from> <name>              copy a variant to edit (variants/<name>.json in the work dir)
  controls [base]                identical copy / filler line / repeated keyword: checks the judges, sets the bar
  compare <base> <variant...>    Haiku screens, Sonnet decides: accept | reject | noise (see below)
  ablate [base] [--only path,..] remove each element in turn; "reject" = removing it loses = it earns its place
  score <variant...> [--rep N] [--jobs group,..]
                                 Sonnet recruiter score per job group + advances (outcome check, never decides)
  apply <variant>                write the variant to .local/cv.json (.bak kept), or to .agents/skills/refine/.local/cv.proposed.json
                                 when cv.json is generated or a symlink (carry the change to its real source yourself)
  list                           variants, bars, job set

Make a variant: pnpm cv-eval new base <name>, edit ONE thing in its JSON, then pnpm cv-eval compare base <name>.
accept = Sonnet net on eval jobs >= bar + ${MARGIN} (bar = filler control's net) and >= 0 on held-out jobs;
reject = <= -(bar + ${MARGIN}); noise = in between. If more than 1 in 4 judge calls fail, the command stops with an
error instead of guessing (re-run: finished calls are cached). Results are cached by content, logged to results.jsonl.
Cost: ~28 Haiku + ~28-44 Sonnet calls per variant with 14 eval / 8 held-out jobs. CV_EVAL_PAR sets parallel calls (max 24).`;

const CV = resolve(REPO_ROOT, ".local/cv.json");

function refreshCv(): void {
  const cmd = loadConfig().cvRefreshCommand;
  if (cmd) execSync(cmd, { stdio: "inherit" });
  if (!existsSync(CV)) die(`${CV} not found: put your CV there (JSON Resume shape), see CLAUDE.md`);
  if (JSON.parse(readFileSync(CV, "utf8")).basics?.name === "Ada Example") die(`${CV} is still the sample CV: replace it with yours`);
}

const fmt = (x: number) => (x > 0 ? "+" : "") + x.toFixed(2);

async function main() {
  const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  const { pos, opts } = parseArgs(rest, ["force"]);
  const num = (k: string, d: number) => {
    if (opts[k] === undefined) return d;
    const n = Number(opts[k]);
    return Number.isInteger(n) && n >= 0 ? n : die(`--${k} must be a whole number`);
  };

  switch (cmd) {
    case "init": {
      refreshCv();
      if (existsSync(variantPath("base")) && !opts.force) die("variants/base.json exists: pass --force to replace it with the current .local/cv.json");
      const cv = JSON.parse(readFileSync(CV, "utf8"));
      saveVariant("original", cv);
      saveVariant("base", cv);
      console.log(`wrote variants/base.json and original.json (${wordCount(cvToMarkdown(cv))} words). Next: pnpm cv-eval jobs`);
      break;
    }
    case "jobs": {
      const [nEval, nHold] = [num("eval", 14), num("holdout", 8)];
      const since = typeof opts.since === "string" ? opts.since : undefined;
      if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) die("--since must be YYYY-MM-DD");
      const ranked = readAll()
        .filter((j) => ["applied", "interviewing", "offer", "suggested", "rejected", "ghosted"].includes(j.status))
        .filter((j) => since === undefined || (j.posted_at ?? "") >= since)
        .sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0))
        .slice(0, Math.ceil((nEval + nHold) * 1.5));
      const { fetched, gone } = await fetchPostings(ranked);
      if (gone.length) console.error(`gone/unsupported: ${gone.join(", ")}`);
      const picked = fetched.slice(0, nEval + nHold);
      if (picked.length < nEval + 2) die(`only ${picked.length} postings fetched; need at least ${nEval + 2} (lower --eval or add roles to the ledger)`);
      const manual = existsSync(resolve(workDir(), "jobs/manifest.json")) ? loadJobs().filter((j) => j.group !== "eval" && j.group !== "holdout") : [];
      // Ledger jobs get the first free j<NN> keys, so hand-made jobs' files are never overwritten.
      const taken = new Set(manual.map((j) => j.k));
      const keys: string[] = [];
      for (let n = 1; keys.length < picked.length; n++) if (!taken.has(`j${String(n).padStart(2, "0")}`)) keys.push(`j${String(n).padStart(2, "0")}`);
      const jobs = picked.map((f, i) => ({
        k: keys[i],
        id: f.id,
        company: f.company,
        role: f.role,
        fit: f.fit,
        location: f.location,
        group: (i < nEval ? "eval" : "holdout") as JobEntry["group"],
        text: f.text,
      }));
      writeJobs(jobs);
      if (manual.length) writeFileSync(resolve(workDir(), "jobs/manifest.json"), JSON.stringify([...loadJobs(), ...manual], null, 1) + "\n");
      console.log(
        `${jobs.filter((j) => j.group === "eval").length} eval + ${jobs.filter((j) => j.group === "holdout").length} held-out jobs${manual.length ? ` + ${manual.length} hand-made jobs kept` : ""}. Next: pnpm cv-eval controls`,
      );
      break;
    }
    case "controls": {
      const r = await runControls(claudeJudge, pos[0] ?? "base");
      for (const x of r.results)
        console.log(`${x.variant} [${x.model}]: ${x.wins}/${x.losses}/${x.ties} net ${fmt(x.net)}${x.failed ? ` (${x.failed} failed)` : ""}`);
      console.log(`bars: haiku ${r.haiku.toFixed(2)}, sonnet ${r.sonnet.toFixed(2)} -> accept needs sonnet >= ${(r.sonnet + MARGIN).toFixed(2)}`);
      for (const w of r.warnings) console.log(`WARNING ${w}`);
      break;
    }
    case "new": {
      const [from, name] = pos;
      if (!from || !name) die("usage: pnpm cv-eval new <from> <name>");
      if (existsSync(variantPath(name)) && !opts.force) die(`variant ${name} exists (pass --force to overwrite)`);
      saveVariant(name, loadVariant(from));
      console.log(`edit ${variantPath(name)} (change ONE thing), then: pnpm cv-eval compare ${from} ${name}`);
      break;
    }
    case "compare": {
      const [base, ...vs] = pos;
      if (!base || !vs.length) die("usage: pnpm cv-eval compare <base> <variant...>");
      if (!floors().measured) console.error("note: controls not run yet; using default bars");
      const ds = await Promise.all(vs.map((v) => decide(claudeJudge, base, v)));
      for (const d of ds) {
        const res = d.results
          .map((r) => `${r.model} ${r.jobs}j ${r.wins}/${r.losses}/${r.ties}${r.failed ? ` (${r.failed} failed)` : ""} ${fmt(r.net)}`)
          .join(" | ");
        console.log(`${d.variant}: ${d.verdict.toUpperCase()}  ${d.why}  [${res}]`);
      }
      break;
    }
    case "ablate": {
      const only = typeof opts.only === "string" ? opts.only.split(",") : undefined;
      const rows = await ablate(claudeJudge, pos[0] ?? "base", only);
      console.log("element | removing it | why");
      for (const r of rows)
        console.log(
          `${r.label} | ${r.decision.verdict === "reject" ? "loses (earns its place)" : r.decision.verdict === "noise" ? "no clear effect (cut candidate)" : "WINS (cut it)"} | ${r.decision.why}`,
        );
      break;
    }
    case "score": {
      if (!pos.length) die("usage: pnpm cv-eval score <variant...> [--rep N]");
      const jobs = selectJobs(loadJobs(), typeof opts.jobs === "string" ? opts.jobs : "all");
      const reps = Math.max(1, num("rep", 1));
      for (const v of pos)
        for (let i = 0; i < reps; i++) {
          const r = await score(claudeJudge, v, jobs, i ? `rep${i}` : "");
          console.log(
            `${v}${reps > 1 ? ` (rep ${i + 1})` : ""}: ${Object.entries(r.byGroup)
              .map(([g, m]) => `${g} ${m}`)
              .join("  ")}  advance ${r.advance}/${r.of}`,
          );
        }
      break;
    }
    case "apply": {
      const v = pos[0] ?? die("usage: pnpm cv-eval apply <variant>");
      const cv = loadVariant(v);
      const words = wordCount(cvToMarkdown(cv));
      const orig = existsSync(variantPath("original")) ? wordCount(cvToMarkdown(loadVariant("original"))) : words;
      if (words > orig * 1.03) console.log(`WARNING: ${words} words vs ${orig} originally; check it still fits your page budget`);
      const generated = !!loadConfig().cvRefreshCommand || (existsSync(CV) && lstatSync(CV).isSymbolicLink());
      if (generated) {
        const out = skillData("refine", "cv.proposed.json");
        mkdirSync(resolve(out, ".."), { recursive: true });
        writeFileSync(out, JSON.stringify(cv, null, 2) + "\n");
        console.log(
          `.local/cv.json is generated or a symlink, so it was not touched.\nWrote ${out}: carry the changes to your CV's real source (diff ${CV} ${out}).`,
        );
      } else {
        if (existsSync(CV)) copyFileSync(CV, `${CV}.bak`);
        writeFileSync(CV, JSON.stringify(cv, null, 2) + "\n");
        console.log(`wrote ${CV} (previous version in cv.json.bak)`);
      }
      break;
    }
    case "list": {
      const f = floors();
      printJson({
        workDir: workDir(),
        variants: listVariants(),
        bars: { ...f, accept: f.sonnet + MARGIN },
        jobs: existsSync(resolve(workDir(), "jobs/manifest.json")) ? loadJobs().map((j) => `${j.k} ${j.group} ${j.company} | ${j.role}`) : [],
      });
      break;
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(2);
  }
}

main().catch((e) => die((e as Error).message));
