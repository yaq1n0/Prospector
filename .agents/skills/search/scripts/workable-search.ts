// Search every Workable employer at once through Workable's public job search (jobs.workable.com), instead of
// probing account boards one by one (apply.workable.com rate-limits that for hours).
// usage: pnpm tsx .agents/skills/search/scripts/workable-search.ts <out.jsonl> [--since YYYY-MM-DD] [--exclude <regex>]
//   Runs several title queries across the UK, pages through each, merges by job id, keeps UK engineering postings
//   published since --since (default 45 days ago). Output: one ats-scan.ts Posting per line (ats "workable",
//   slug = Workable company id, url = jobs.workable.com view page), appended as found. A query that keeps failing is
//   reported as a GAP at the end; the other queries still run.
// ~1 req/sec, no auth, no personal data in requests.
import { appendFileSync, writeFileSync } from "node:fs";
import { relevantLocation } from "../../../../src/location";
import { DEFAULT_EXCLUDE, ENG, flags, retryAfterS, toDate, type Posting } from "./ats-scan";

const MAX_WAIT_S = 120;

const QUERIES = [
  "software engineer",
  "engineer",
  "developer",
  "software",
  "devops",
  "security",
  "full stack",
  "backend",
  "frontend",
  "technical staff",
  "platform",
];
const API = "https://jobs.workable.com/api/v1/jobs";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;

async function page(query: string, token?: string): Promise<any> {
  const u = new URL(API);
  u.searchParams.set("query", query);
  u.searchParams.set("location", "United Kingdom");
  if (token) u.searchParams.set("pageToken", token);
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = last + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetch(u, { headers: { "User-Agent": "job-board-reader/0.1", Accept: "application/json" } }).catch(() => undefined);
    if (res?.ok) return res.json();
    console.error(`${res?.status ?? "network error"} ${query} (attempt ${attempt + 1})`);
    // A Retry-After of hours would stall the whole run silently: give this query up (reported as a GAP) instead.
    const ra = retryAfterS(res?.headers.get("retry-after"));
    if (ra > MAX_WAIT_S) throw new Error(`jobs.workable.com asked to wait ${Math.round(ra / 60)} min for "${query}"`);
    await sleep(Math.max(Number.isFinite(ra) ? ra : 0, 10 * (attempt + 1)) * 1000);
  }
  throw new Error(`jobs.workable.com kept failing for "${query}"`);
}

const strip = (h = "") =>
  h
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

export function toPosting(j: any): Posting {
  const p: Posting = {
    company: j.company?.title ?? "",
    ats: "workable",
    slug: j.company?.id ?? "",
    id: j.id,
    title: j.title,
    url: j.url,
    location: relevantLocation(j.locations ?? [], j.workplace),
    rawLocation: [...(j.locations ?? []), j.workplace].filter(Boolean).join("; "),
    posted_at: toDate(j.created),
    text: strip([j.description, j.requirementsSection, j.benefitsSection].filter(Boolean).join(" ")),
    flags: [],
  };
  p.flags = flags(p);
  // Syndicated from another job board (externalDomain, e.g. a diversity board): `created` is when Workable listed it,
  // not when the employer posted it, so the role may be months old. Check the employer's own board for the real date.
  if (j.externalDomain)
    p.flags.push(
      `SYNDICATED:${
        String(j.externalDomain)
          .replace(/^https?:\/\//, "")
          .split("/")[0]
      }`,
    );
  return p;
}

/**
 * Run the queries, appending each kept posting to `out` as it is found (a crash keeps what was read). A query that
 * keeps failing is logged and returned as a gap; the others still run.
 */
export async function search(out: string, since: string, exclude: RegExp, queries = QUERIES): Promise<{ raw: number; kept: number; gaps: string[] }> {
  writeFileSync(out, "");
  const seen = new Set<string>();
  const gaps: string[] = [];
  let raw = 0;
  for (const q of queries) {
    let token: string | undefined,
      pages = 0,
      total = 0,
      old = 0;
    try {
      do {
        const d = await page(q, token);
        total = d.totalSize;
        for (const j of d.jobs ?? []) {
          raw++;
          const p = toPosting(j);
          if (p.posted_at && p.posted_at < since) old++;
          if (seen.has(p.id) || !p.location || !ENG.test(p.title) || exclude.test(p.title) || (p.posted_at && p.posted_at < since)) continue;
          seen.add(p.id);
          appendFileSync(out, JSON.stringify(p) + "\n");
        }
        token = d.nextPageToken;
        pages++;
      } while (token && pages < 200);
    } catch (e) {
      gaps.push(`"${q}" after ${pages} pages: ${(e as Error).message}`);
      console.error(`GAP "${q}" after ${pages} pages: ${(e as Error).message}`);
      continue;
    }
    console.error(`"${q}": ${total} UK results, ${pages} pages, ${old} older than ${since}; kept so far ${seen.size}`);
  }
  return { raw, kept: seen.size, gaps };
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const opt = (k: string) => {
    const i = args.indexOf(k);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const exArg = opt("--exclude");
  const since = opt("--since") ?? new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10);
  const out = args[0];
  if (!out) {
    console.error("usage: workable-search.ts <out.jsonl> [--since YYYY-MM-DD] [--exclude <regex>]");
    process.exit(2);
  }
  const { raw, kept, gaps } = await search(out, since, exArg ? new RegExp(exArg, "i") : DEFAULT_EXCLUDE);
  console.log(`${raw} results read, ${kept} kept -> ${out}${gaps.length ? `; GAPS (rerun later): ${gaps.join("; ")}` : ""}`);
}
if (process.argv[1]?.endsWith("workable-search.ts")) main();
