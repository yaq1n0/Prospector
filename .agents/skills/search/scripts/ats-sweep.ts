// Read many ATS boards (thousands, from ats-discover.ts plus targets.txt) and keep recent UK engineering postings.
// usage: pnpm tsx .agents/skills/search/scripts/ats-sweep.ts <outDir> <boards.txt>... [--since YYYY-MM-DD] [--exclude <regex>]
//   boards.txt: `Name|ats:slug` lines (ats-scan.ts format; the name may just be the slug). Duplicates merge.
//   --since: drop postings published before this date (postings with no date are kept). Default: 45 days ago.
//   --exclude: the candidate's title filter (see ats-scan.ts).
// Resumable: <outDir>/boards.jsonl records every board read (hit/miss with counts, or unavailable/error); a rerun skips
// boards recorded as hit or miss and reads the rest again. Kept postings append to <outDir>/postings.jsonl.
// Lines naming an unknown ATS are reported as BAD-ATS and never read.
// A host down after several failing boards in a row is waited out (10 min, twice). A single failing board, a block
// (403, bot check) or a Retry-After past the cap is recorded unavailable at once; with a Retry-After, so is the rest
// of that host's queue, without requests.
// For boards with kept postings it looks up the company's own name (see boardName()).
// One worker per ATS, ~1 req/sec per host, per provider for per-company subdomains (shared limiter in ats-scan.ts). Run one sweep at a time.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atsOf, BoardUnavailable, board, dedupe, DEFAULT_EXCLUDE, ENG, flags, get, getText, retryHost, type Posting } from "./ats-scan";
import { feedName, FEEDS, type FeedAts } from "./feeds";

type Ats = Posting["ats"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A careers page whose title names the company, for feed ATSs whose feed doesn't. */
function careersPage(ats: FeedAts, slug: string): string | undefined {
  if (ats === "pinpoint") return `https://${slug}.pinpointhq.com/`;
  if (ats === "bamboohr") return `https://${slug}.bamboohr.com/careers`;
  if (ats === "workday") {
    const [hostPart, site] = slug.split("/");
    return hostPart && site ? `https://${hostPart}.myworkdayjobs.com/${site}` : undefined;
  }
  return undefined;
}
/** Titles that name the platform or nothing, not the company. */
const GENERIC = /^(workday|bamboohr|pinpoint|teamtailor|personio|careers?|jobs?|home|job board|open positions|)$/i;

/**
 * Company name as the board itself shows it; falls back to the slug. Greenhouse/Workable from their APIs; Teamtailor
 * and Personio from the feed just read (channel title, subcompany; no request); Ashby, Lever, Pinpoint, BambooHR and
 * Workday from the board page's <title>. A non-OK or bot-check page falls back to the slug (its title is not a
 * company name), as does a title that only names the platform. Every request goes through the shared limiter.
 */
export async function boardName(ats: Ats, slug: string): Promise<string> {
  const named = (t?: string) => {
    const n = titleName(t ?? "");
    return n && !GENERIC.test(n) ? n : slug;
  };
  try {
    if (ats === "greenhouse") return named((await get(`https://boards-api.greenhouse.io/v1/boards/${slug}`))?.name);
    if (ats === "workable") return named((await get(`https://apply.workable.com/api/v1/widget/accounts/${slug}`))?.name);
    let url: string | undefined;
    if ((FEEDS as string[]).includes(ats)) {
      const fromFeed = feedName(ats as FeedAts, slug);
      if (fromFeed) return named(fromFeed);
      url = careersPage(ats as FeedAts, slug);
    } else url = ats === "ashby" ? `https://jobs.ashbyhq.com/${slug}` : `https://jobs.${ats === "lever-eu" ? "eu." : ""}lever.co/${slug}`;
    if (!url) return slug;
    const html = await getText(url, { accept: "text/html" });
    return named(html?.match(/<title[^>]*>([^<]*)/i)?.[1]?.trim());
  } catch {
    return slug;
  }
}
/** "Accurx Jobs" / "Jobs at Accurx" / "Accurx - Careers" -> "Accurx". */
export function titleName(t: string): string {
  return t
    .replace(/&amp;/g, "&")
    .replace(/^(jobs|careers|open positions) at /i, "")
    .replace(/^(jobs|careers)\s*[-|–]\s*/i, "")
    .replace(/\s*[-|–]?\s*(jobs|careers|job board|open positions)\s*$/i, "")
    .trim();
}

/** Same filter as ats-scan.ts, plus a publish-date floor. */
export function keep(p: Posting, exclude: RegExp, since: string): boolean {
  return Boolean(p.location) && ENG.test(p.title) && !exclude.test(p.title) && (!p.posted_at || p.posted_at >= since);
}

/** Lowercase `ats:slug`, for matching only: requests keep the slug's own case (Workday site names can need it). */
const keyOf = (ats: string, slug: string) => `${ats}:${slug}`.toLowerCase();

/**
 * Boards still to read, one queue of [slug, name] per ATS. Done = recorded as hit or miss in boardsFile; unavailable
 * and error boards are read again.
 */
export function plan(inputs: string[], boardsFile: string): { total: number; done: number; queues: Map<Ats, [string, string][]>; bad: string[] } {
  const done = new Set<string>();
  if (existsSync(boardsFile))
    for (const l of readFileSync(boardsFile, "utf8").split("\n").filter(Boolean)) {
      const b = JSON.parse(l);
      if (b.status === "hit" || b.status === "miss") done.add(keyOf(b.ats, b.slug));
    }
  // key -> [ats, slug as first written, name] (a real name from targets.txt beats the slug placeholder from discovery)
  const all = new Map<string, [Ats, string, string]>();
  const bad: string[] = []; // lines naming an ATS we don't read: reported, never requested
  for (const f of inputs)
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const [name, spec] = t.split("|").map((s) => s.trim());
      if (!spec?.includes(":")) continue; // probe lines (no ats) belong to ats-scan.ts
      const i = spec.indexOf(":");
      const ats = atsOf(spec.slice(0, i)),
        slug = spec.slice(i + 1);
      if (!ats) {
        bad.push(t);
        continue;
      }
      const key = keyOf(ats, slug);
      const had = all.get(key);
      if (!had) all.set(key, [ats, slug, name]);
      else if (had[2].toLowerCase() === had[1].toLowerCase()) had[2] = name;
    }
  const queues = new Map<Ats, [string, string][]>();
  let n = 0;
  for (const [key, [ats, slug, name]] of all) {
    if (done.has(key)) continue;
    if (!queues.has(ats)) queues.set(ats, []);
    queues.get(ats)!.push([slug, name]);
    n++;
  }
  return { total: all.size, done: all.size - n, queues, bad };
}

export interface SweepOpts {
  exclude: RegExp;
  since: string;
  /** One record per board read (hit/miss/unavailable/error). */
  onBoard: (rec: Record<string, unknown>) => void;
  onPosting: (p: Posting) => void;
  /** How long to wait out a refusing host before trying it again. */
  waitMs?: number;
}

/** Read one ATS's queue in order, through the shared per-host limiter. */
export async function sweepQueue(ats: Ats, q: [string, string][], o: SweepOpts): Promise<void> {
  for (const [slug, name] of q) {
    let rec: Record<string, unknown>;
    for (let tries = 0; ; tries++) {
      try {
        const found = await board(ats, slug, name, (t, d) => ENG.test(t) && !o.exclude.test(t) && (!d || d >= o.since));
        if (!found) {
          rec = { ats, slug, status: "miss" };
          break;
        }
        const ps = dedupe(found);
        const kept = ps.filter((p) => keep(p, o.exclude, o.since));
        let company = name;
        if (kept.length && company.toLowerCase() === slug.toLowerCase()) company = await boardName(ats, slug);
        // A posting that names its own employer (Personio subcompany) keeps it.
        for (const p of kept) o.onPosting({ ...p, company: p.company !== name ? p.company : company, flags: flags(p) });
        rec = { ats, slug, name: company, status: "hit", total: ps.length, uk_eng: ps.filter((p) => keep(p, o.exclude, "0000")).length, kept: kept.length };
        break;
      } catch (e) {
        if (!(e instanceof BoardUnavailable)) {
          rec = { ats, slug, status: "error", why: (e as Error).message };
          break;
        }
        // Blocked, told to come back after hours, or only this board failing (its host isn't down): don't sit on it;
        // a later rerun reads it. A host down for a long Retry-After makes the rest of its queue fail at once, without
        // requests. Only a host down from several failures in a row is waited out.
        if (e.later || !e.down || tries >= 2) {
          rec = { ats, slug, status: "unavailable", why: e.message };
          break;
        }
        console.error(`${ats} refused (${e.message}); waiting ${Math.round((o.waitMs ?? 600_000) / 60_000)} min`);
        await sleep(o.waitMs ?? 600_000);
        if (e.host) retryHost(e.host);
      }
    }
    o.onBoard(rec);
  }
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
  const [outDir, ...inputs] = args;
  if (!outDir || !inputs.length) {
    console.error("usage: ats-sweep.ts <outDir> <boards.txt>... [--since YYYY-MM-DD] [--exclude <regex>]");
    process.exit(2);
  }
  const exclude = exArg ? new RegExp(exArg, "i") : DEFAULT_EXCLUDE;
  mkdirSync(outDir, { recursive: true });
  const boardsFile = join(outDir, "boards.jsonl"),
    postingsFile = join(outDir, "postings.jsonl");
  const { total, done, queues, bad } = plan(inputs, boardsFile);
  for (const l of bad) console.error(`BAD-ATS (unknown ATS, not read): ${l}`);
  const todo = total - done;
  console.error(`${total} boards, ${done} already read, ${todo} to read; since ${since}`);
  let n = 0;
  const o: SweepOpts = {
    exclude,
    since,
    onPosting: (p) => appendFileSync(postingsFile, JSON.stringify(p) + "\n"),
    onBoard: (rec) => {
      appendFileSync(boardsFile, JSON.stringify({ ...rec, at: new Date().toISOString() }) + "\n");
      if (++n % 200 === 0) console.error(`${n}/${todo}`);
    },
  };
  await Promise.all([...queues].map(([ats, q]) => sweepQueue(ats, q, o)));
  console.error(`done: ${n} boards read`);
}
if (process.argv[1]?.endsWith("ats-sweep.ts")) main();
