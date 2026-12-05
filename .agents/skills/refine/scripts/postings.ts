// Re-fetch the posting text for ledger roles and count market keywords against the CV.
// usage: pnpm tsx .agents/skills/refine/scripts/postings.ts <out.json> [--status suggested,applied,...] [--min-fit N] [--cv path/to/cv.json]
//   Defaults: statuses applied,interviewing,offer,rejected,ghosted,suggested; min-fit 0; cv .local/cv.json
//   (run the config's cvRefreshCommand first if it has one).
// Writes {fetched:[{id,company,role,fit,posted_at,status,text}], gone:[ids], counts:[...]} to out.json (keep it under .agents/skills/refine/.local/:
// posting text is job data). Prints: gone/unsupported postings, keyword table (postings mentioning / weighted / in CV?),
// and the "N+ years" asks per posting.
// Fetching: one board request per company (Ashby has no single-posting API), via search's ats-scan board(); Workable uses the
// public v2 single-job endpoint. ~1 req/sec per host (shared limiter in board()); no auth, no personal headers.
// Weight = fit score (default 50) x2 for applied/interviewing/offer — the roles the candidate is actually targeting.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { board, BoardUnavailable, get, type Posting } from "../../search/scripts/ats-scan";
import { REPO_ROOT } from "../../../../src/config";
import { readAll } from "../../../../src/ledger";
import type { Job } from "../../../../src/types";

type Ats = "greenhouse" | "ashby" | "lever" | "lever-eu" | "workable";

/** Board + posting id from the posting URL (more reliable than the ledger id's slug, e.g. acme-widgets vs acmewidgets). */
export function locate(job: Job): { ats: Ats; slug: string; pid: string } | undefined {
  const u = new URL(job.url);
  const parts = u.pathname.split("/").filter(Boolean);
  if (u.host === "jobs.ashbyhq.com") return { ats: "ashby", slug: parts[0], pid: parts[1] };
  if (u.host === "jobs.lever.co") return { ats: "lever", slug: parts[0], pid: parts[1] };
  if (u.host === "jobs.eu.lever.co") return { ats: "lever-eu", slug: parts[0], pid: parts[1] };
  if (u.host === "apply.workable.com") return { ats: "workable", slug: parts[0], pid: parts[2] };
  const gh = u.searchParams.get("gh_jid") ?? (u.host.endsWith("greenhouse.io") ? parts[parts.length - 1] : undefined);
  if (gh) {
    // Custom career-site URLs (e.g. careers pages on the company's own domain) don't carry the board slug: take it from the ledger id, minus hyphens.
    const slug = u.host.endsWith("greenhouse.io") && parts[0] !== "jobs" ? parts[0] : job.id.split(":")[1].replace(/-/g, "");
    return { ats: "greenhouse", slug, pid: gh };
  }
  return undefined;
}

// Keyword groups: label -> regex over lower-cased posting text. CV match uses the same regex on the CV JSON text.
// Edit freely; keep labels short. Order = display order within the table (sorted by weight anyway).
export const KEYWORDS: Record<string, RegExp> = {
  Python: /\bpython\b/,
  TypeScript: /\btypescript\b|\bts\b/,
  JavaScript: /\bjavascript\b/,
  Go: /\bgolang\b|\bgo\b(?= |,|\/)(?!.{0,3}(to|live|beyond|deep))/,
  "Java/Kotlin": /\bjava\b|\bkotlin\b/,
  Rust: /\brust\b/,
  React: /\breact\b/,
  "Node.js": /\bnode(\.js)?\b/,
  "SQL/Postgres": /\bpostgres|\bsql\b/,
  AWS: /\baws\b/,
  GCP: /\bgcp\b|google cloud/,
  Kubernetes: /kubernetes|\bk8s\b/,
  "Terraform/IaC": /terraform|infrastructure as code/,
  LLM: /\bllms?\b|large language model/,
  "Agents/agentic": /\bagent(s|ic)?\b/,
  Evals: /\bevals?\b|evaluation/,
  Prompting: /\bprompt/,
  "RAG/retrieval": /\brag\b|retrieval/,
  "Tool use": /tool[- ](use|calling|call)|function calling/,
  MCP: /\bmcp\b|model context protocol/,
  Guardrails: /guardrail/,
  "Prompt injection": /prompt injection/,
  Security: /\bsecurity\b|\bsecure\b/,
  "AI safety": /\bsafety\b|\bsafe\b/,
  Observability: /observability|opentelemetry|monitoring|tracing/,
  "Data pipelines": /pipeline/,
  "Distributed systems": /distributed system/,
  APIs: /\bapis?\b/,
  Integrations: /integration/,
  Testing: /\btest(s|ing)?\b/,
  "CI/CD": /ci\/cd|continuous (integration|delivery|deployment)/,
  "Product-minded": /product[- ](minded|engineer|sense|thinking)|product engineering/,
  "End-to-end ownership": /end[- ]to[- ]end|ownership|\bown\b/,
  "Customers/users": /customer|\busers?\b/,
  "Ship fast": /\bship(ping)?\b|fast[- ]paced|move fast|velocity/,
  Startup: /start-?up|early[- ]stage|series [a-c]\b/,
  Mentoring: /mentor/,
  "Fintech/payments": /fintech|payment|billing|financial/,
  "Compliance/regulation": /complian|regulat|\baudit/,
  "Full stack": /full[- ]?stack/,
  Backend: /back[- ]?end/,
  Frontend: /front[- ]?end/,
  "Scale/performance": /\bscal(e|able|ability|ing)\b|performance|latency/,
  Communication: /communicat|collaborat/,
  "Experiment/metrics": /experiment|a\/b|metrics|data[- ]driven/,
};

export interface FetchedPosting {
  id: string;
  company: string;
  role: string;
  fit?: number;
  posted_at?: string;
  status: string;
  location?: string;
  text: string;
}

/** Current posting text for each ledger job (gone/unsupported ones listed in `gone`). Also used by `pnpm cv-eval jobs`. */
export async function fetchPostings(jobs: Job[]): Promise<{ fetched: FetchedPosting[]; gone: string[] }> {
  const boards = new Map<string, Posting[] | null | "unavailable">();
  const fetched: FetchedPosting[] = [];
  const gone: string[] = [];
  for (const j of jobs) {
    const loc = locate(j);
    if (!loc) {
      gone.push(`${j.id} (unsupported url)`);
      continue;
    }
    let text: string | undefined;
    if (loc.ats === "workable") {
      // v3 list has no description; the v2 single-job endpoint does.
      let d: any;
      try {
        d = await get(`https://apply.workable.com/api/v2/accounts/${loc.slug}/jobs/${loc.pid}`);
      } catch (e) {
        if (!(e instanceof BoardUnavailable)) throw e;
        gone.push(`${j.id} (board unavailable: rate-limited or down, retry later)`);
        continue;
      }
      if (d)
        text = [d.description, d.requirements, d.benefits]
          .filter(Boolean)
          .join(" ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/\s+/g, " ");
    } else {
      const key = `${loc.ats}:${loc.slug}`;
      if (!boards.has(key)) {
        try {
          boards.set(key, await board(loc.ats, loc.slug, j.company));
        } catch (e) {
          if (!(e instanceof BoardUnavailable)) throw e;
          boards.set(key, "unavailable");
        }
      }
      const b = boards.get(key);
      if (b === "unavailable") {
        gone.push(`${j.id} (board unavailable: rate-limited or down, retry later)`);
        continue;
      }
      text = b?.find((p) => p.id === loc.pid)?.text;
    }
    if (!text) {
      gone.push(j.id);
      continue;
    }
    fetched.push({ id: j.id, company: j.company, role: j.role, fit: j.fit?.score, posted_at: j.posted_at, status: j.status, location: j.location, text });
  }

  return { fetched, gone };
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const out = args[0];
  if (!out) {
    console.error("usage: postings.ts <out.json> [--status a,b] [--min-fit N] [--cv path]");
    process.exit(2);
  }
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const statuses = (opt("--status") ?? "applied,interviewing,offer,rejected,ghosted,suggested").split(",");
  const minFit = Number(opt("--min-fit") ?? 0);
  const cvPath = resolve(opt("--cv") ?? resolve(REPO_ROOT, ".local/cv.json"));
  if (!existsSync(cvPath)) {
    console.error(`CV not found: ${cvPath}. Create .local/cv.json (symlink or copy, JSON Resume shape) or pass --cv.`);
    process.exit(2);
  }
  const cv = readFileSync(cvPath, "utf8").toLowerCase();

  const jobs = readAll().filter((j) => statuses.includes(j.status) && (j.fit?.score ?? 0) >= minFit);
  const { fetched, gone } = await fetchPostings(jobs);

  const weight = (f: (typeof fetched)[number]) => (f.fit ?? 50) * (["applied", "interviewing", "offer"].includes(f.status) ? 2 : 1);
  const total = fetched.reduce((s, f) => s + weight(f), 0);
  const counts = Object.entries(KEYWORDS)
    .map(([label, re]) => {
      const hits = fetched.filter((f) => re.test(f.text.toLowerCase()));
      return { label, n: hits.length, weighted: Math.round((100 * hits.reduce((s, f) => s + weight(f), 0)) / (total || 1)), inCv: re.test(cv) };
    })
    .sort((a, b) => b.weighted - a.weighted);

  writeFileSync(out, JSON.stringify({ fetched, gone, counts }, null, 1));
  console.log(`fetched ${fetched.length}/${jobs.length}; gone/unsupported: ${gone.length ? gone.join(", ") : "none"}`);
  console.log("\nkeyword | postings | weighted% | in CV");
  for (const c of counts) console.log(`${c.label} | ${c.n}/${fetched.length} | ${c.weighted} | ${c.inCv ? "yes" : "NO"}`);
  console.log("\nyears asked:");
  for (const f of fetched) {
    const yrs = [...f.text.matchAll(/(\d+)\s*\+?\s*(?:-|–|to)?\s*\d*\+?\s*years/gi)].map((m) => m[0].replace(/\s+/g, " "));
    console.log(`${f.company} | ${f.role} | fit ${f.fit ?? "?"} | ${f.posted_at ?? "?"} | ${[...new Set(yrs)].join("; ") || "-"}`);
  }
}
// realpath: the skill may be run through the .claude/skills symlink
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
