// Scan public ATS job boards for UK/remote engineering roles.
// usage: pnpm tsx .agents/skills/search/scripts/ats-scan.ts <companies.txt> <out.json> [--all] [--exclude <regex>]
//   companies.txt: one per line `Company Name|slug` (probe greenhouse, ashby, lever, lever-eu, workable in that order)
//                  or `Company Name|ats:slug` to skip probing (ats = greenhouse|ashby|lever|lever-eu|workable); `#` comments.
//                  The candidate's list is .agents/skills/search/.local/targets.txt (gitignored), never tracked.
//   --all: keep every posting (skip title/location filters).
//   --exclude <regex>: case-insensitive title regex to drop (replaces the default, which drops only non-engineering
//                  functions). Put the candidate's level/specialty filter here (see .agents/skills/search/.local/learned.md).
// Writes full normalised postings (with plain-text description) to out.json; prints a compact table + board hit/miss.
// `location` is reduced to the profile-relevant parts (src/location.ts; raw ATS text in `rawLocation`);
// `posted_at` is the ATS publish date as YYYY-MM-DD (per-ATS field noted in board()).
// Report lines: HIT (board found), MISS (no board at that slug), UNAVAILABLE (the host kept rate-limiting or failing after
// backoff; rerun those lines, ideally later, never in parallel with another scan).
// ~1 req/sec per host; no auth, no personal headers. Importable: exports board() (throws BoardUnavailable) and toDate().
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { relevantLocation } from "../../../../src/location";

type Ats = "greenhouse" | "ashby" | "lever" | "lever-eu" | "workable";
const ORDER: Ats[] = ["greenhouse", "ashby", "lever", "lever-eu", "workable"];
export interface Posting {
  company: string;
  ats: Ats;
  slug: string;
  id: string;
  title: string;
  url: string;
  location: string;
  rawLocation: string;
  salary?: string;
  posted_at?: string;
  text: string;
  flags: string[];
}

/** ISO datetime or ms epoch -> YYYY-MM-DD (UTC); undefined if missing/unparseable. */
export function toDate(v: unknown): string | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const d = new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/** The board's host kept refusing (HTTP 429/5xx or network errors) after retries: unknown, not a miss. */
export class BoardUnavailable extends Error {}

const last: Record<string, number> = {};
/** Hosts that refused past the backoff in this process: later calls fail at once rather than waiting again. */
const down = new Map<string, string>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits between attempts after a refusal; a longer Retry-After wins. One over MAX_WAIT_S gives up at once. */
const BACKOFF_S = [5, 20, 60, 120];
const MAX_WAIT_S = 120;

/**
 * JSON from a public ATS endpoint. null = the board doesn't exist (404 and other 4xx, or a non-JSON answer).
 * Throws BoardUnavailable when the host is rate-limiting or failing: the caller must not read that as "no board".
 * ~1 req/sec per host in this process. Several scanner processes at once share no limiter: run one at a time.
 */
export async function get(url: string, body?: unknown): Promise<any | null> {
  const host = new URL(url).host;
  if (down.has(host)) throw new BoardUnavailable(down.get(host));
  let why = "";
  for (let attempt = 0; attempt <= BACKOFF_S.length; attempt++) {
    const wait = (last[host] ?? 0) + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    last[host] = Date.now();
    let res: Response | undefined;
    try {
      res = await fetch(
        url,
        body === undefined
          ? { headers: { "User-Agent": "job-board-reader/0.1", Accept: "application/json" } }
          : {
              method: "POST",
              body: JSON.stringify(body),
              headers: { "User-Agent": "job-board-reader/0.1", Accept: "application/json", "Content-Type": "application/json" },
            },
      );
    } catch (e) {
      why = (e as Error).message;
    }
    if (res) {
      if (res.ok) return res.json().catch(() => null);
      if (res.status !== 429 && res.status < 500) return null;
      why = `HTTP ${res.status}`;
    }
    const retryAfter = Number(res?.headers.get("retry-after"));
    if (attempt === BACKOFF_S.length || retryAfter > MAX_WAIT_S) {
      if (retryAfter > MAX_WAIT_S) why += ` (Retry-After ${Math.round(retryAfter / 60)} min)`;
      break;
    }
    const s = Math.min(Math.max(BACKOFF_S[attempt], Number.isFinite(retryAfter) ? retryAfter : 0), MAX_WAIT_S);
    console.error(`${host}: ${why}, retrying in ${s}s`);
    await sleep(s * 1000);
    // Back off the whole host, not just this URL.
    last[host] = Date.now();
  }
  down.set(host, `${host}: ${why}`);
  throw new BoardUnavailable(`${host}: ${why}`);
}

const strip = (html = "") =>
  html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

type Raw = Omit<Posting, "company" | "ats" | "slug" | "flags" | "location" | "rawLocation"> & { locs: (string | undefined)[]; workplace?: string };

export async function board(ats: Ats, slug: string, company: string): Promise<Posting[] | null> {
  const P = ({ locs, workplace, ...p }: Raw): Posting => ({
    company,
    ats,
    slug,
    flags: [],
    ...p,
    location: relevantLocation(locs, workplace),
    rawLocation: [...locs, workplace].filter(Boolean).join("; "),
  });
  if (ats === "greenhouse") {
    const d = await get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
    if (!d?.jobs) return null;
    // posted_at: `first_published` (present on live boards, verified 2026-12); fall back to `updated_at`, which also moves
    // on edits/re-posts, so it can make an old posting look fresh.
    return d.jobs.map((j: any) =>
      P({
        id: String(j.id),
        title: j.title,
        url: j.absolute_url,
        locs: [j.location?.name, ...(j.offices ?? []).map((o: any) => o.name)],
        posted_at: toDate(j.first_published ?? j.updated_at),
        text: strip(j.content),
      }),
    );
  }
  if (ats === "ashby") {
    const d = await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
    if (!d?.jobs) return null;
    // posted_at: `publishedAt`. `isRemote` is true on many Hybrid postings, so trust `workplaceType` when it is set;
    // without it, add "Remote" as a location (keeps the city) rather than as the workplace (which would drop it).
    return d.jobs
      .filter((j: any) => j.isListed !== false)
      .map((j: any) =>
        P({
          id: j.id,
          title: j.title,
          url: j.jobUrl,
          locs: [j.location, ...(j.secondaryLocations ?? []).map((s: any) => s.location), !j.workplaceType && j.isRemote ? "Remote" : undefined],
          workplace: j.workplaceType ?? undefined,
          salary: j.compensation?.compensationTierSummary ?? undefined,
          posted_at: toDate(j.publishedAt),
          text: j.descriptionPlain ?? strip(j.descriptionHtml),
        }),
      );
  }
  if (ats === "lever" || ats === "lever-eu") {
    const host = ats === "lever" ? "api.lever.co" : "api.eu.lever.co";
    const d = await get(`https://${host}/v0/postings/${slug}?mode=json`);
    if (!Array.isArray(d)) return null;
    // posted_at: `createdAt` (ms epoch); Lever's public API has no separate publish date.
    return d.map((j: any) =>
      P({
        id: j.id,
        title: j.text,
        url: j.hostedUrl,
        locs: [j.categories?.location, ...(j.categories?.allLocations ?? [])],
        workplace: j.workplaceType,
        salary: j.salaryRange ? `${j.salaryRange.currency} ${j.salaryRange.min}-${j.salaryRange.max} ${j.salaryRange.interval}` : undefined,
        posted_at: toDate(j.createdAt),
        text: [j.descriptionPlain, ...(j.lists ?? []).map((l: any) => `${l.text}: ${strip(l.content)}`), j.additionalPlain].filter(Boolean).join(" "),
      }),
    );
  }
  // Workable: the v1 widget API often returns no `jobs` (or [] while the board has postings); the v3 POST API is reliable.
  // v3 list has no description, so `text` is empty: open the posting to vet it. posted_at: `published`.
  // v3 pages 10 results at a time: follow `nextPage` (sent back as `token`) until it runs out.
  const d = await get(`https://apply.workable.com/api/v3/accounts/${slug}/jobs`, {});
  if (!d?.results) return null;
  const results: any[] = [...d.results];
  for (let next = d.nextPage, page = 1; next && page < 50; page++) {
    const more = await get(`https://apply.workable.com/api/v3/accounts/${slug}/jobs`, { token: next });
    if (!more?.results?.length) break;
    results.push(...more.results);
    next = more.nextPage;
  }
  return results.map((j: any) =>
    P({
      id: j.shortcode,
      title: j.title,
      url: `https://apply.workable.com/${slug}/j/${j.shortcode}/`,
      locs: (j.locations?.length ? j.locations.filter((l: any) => !l.hidden) : [j.location]).map((l: any) => [l?.city, l?.country].filter(Boolean).join(", ")),
      workplace: j.workplace ?? (j.remote ? "remote" : undefined),
      posted_at: toDate(j.published),
      text: "",
    }),
  );
}

/** Engineering titles. Wide on purpose: a title missed here is never seen, while a wrong one is cheap to skip by hand.
 *  AI labs use "Member of Technical Staff"; others "Full Stack (TypeScript)", "SRE", "Penetration Tester". */
export const ENG =
  /engineer|developer|programmer|\bsde\b|\bswe\b|technical staff|\bmts\b|software (craftsperson|craftsman|builder)|full[- ]?stack (dev|eng|\(|$)|back[- ]?end (dev|eng|\(|$)|front[- ]?end (dev|eng|\(|$)|devops|devsecops|\bsre\b|site reliability|penetration tester|pentester|security researcher/i;
/** Default title exclude: engineering-sounding titles that aren't software jobs. Level filters are per candidate (--exclude).
 *  "network" spares "Network Security"; keep a candidate's own --exclude just as careful (see SKILL.md). */
export const DEFAULT_EXCLUDE = /\b(sales|solutions?|support|recruit|data scientist|analyst|hardware|network(?! security)|it\b)/i;

function flags(p: Posting): string[] {
  const t = p.text.toLowerCase(),
    f: string[] = [];
  // "without sponsorship for an export license" is not a visa statement, so require visa/immigration nearby.
  if (
    /(unable to|not able to|cannot|can't|do not|don't|won't|will not|not) (currently )?(offer|provide|support|sponsor)[^.]{0,30}(visa|immigration|work permit)|without (the need for )?(visa|immigration) sponsorship|no visa sponsorship|(visa )?sponsorship is not (available|offered|provided)/.test(
      t,
    )
  )
    f.push("NO-SPONSOR?");
  // "long-term working rights" reads as no-sponsorship even when the company sponsors elsewhere: always read it.
  if (/right to work|working rights|right-to-work/.test(t)) f.push("rtw-mention");
  if (/(visa )?sponsorship (is )?(available|offered|provided)|(we|can|will) (offer|provide|sponsor)[^.]{0,30}(visa|sponsorship)/.test(t)) f.push("SPONSOR+");
  if (/security clearance|\b(sc|dv)\b[ -](clearance|cleared|vetting|eligib)|eligib\w* (for|to obtain|to hold) (sc|dv|security)|\bdeveloped vetting\b/.test(t))
    f.push("clearance");
  return f;
}

/** One posting per role: some boards list the same role once per country. Same title + description = same role; locations merge. */
export function dedupe(ps: Posting[]): Posting[] {
  const byKey = new Map<string, Posting>();
  for (const p of ps) {
    const key = `${p.title.trim().toLowerCase()}\n${p.text}`;
    const seen = byKey.get(key);
    if (!seen || !p.text) {
      byKey.set(seen ? `${key}\n${p.id}` : key, p); // empty text (Workable lists) can't be compared: keep it
      continue;
    }
    const locs = [seen.location, p.location].flatMap((l) => l.split("; ")).filter(Boolean);
    // Keep a UK-relevant requisition's id/url (the ledger records it), not a foreign one listed first.
    if (!seen.location && p.location) Object.assign(seen, { id: p.id, url: p.url, salary: p.salary ?? seen.salary });
    seen.location = [...new Set(locs)].join("; ");
    seen.rawLocation = [seen.rawLocation, p.rawLocation].filter(Boolean).join("; ");
    if (p.posted_at && (!seen.posted_at || p.posted_at < seen.posted_at)) seen.posted_at = p.posted_at;
  }
  return [...byKey.values()];
}

async function main() {
  const [inFile, outFile, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  if (!inFile || !outFile) {
    console.error("usage: ats-scan.ts <companies.txt> <out.json> [--all] [--exclude <regex>]");
    process.exit(2);
  }
  const all = rest.includes("--all");
  const ex = rest.indexOf("--exclude");
  if (ex >= 0 && !rest[ex + 1]) {
    console.error("--exclude needs a regex");
    process.exit(2);
  }
  let EXCLUDE = DEFAULT_EXCLUDE;
  try {
    if (ex >= 0) EXCLUDE = new RegExp(rest[ex + 1], "i");
  } catch (e) {
    console.error(`--exclude: ${(e as Error).message}`);
    process.exit(2);
  }
  const lines = readFileSync(inFile, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const out: Posting[] = [];
  const report: string[] = [];
  for (const line of lines) {
    const [name, spec] = line.split("|").map((s) => s.trim());
    const [a, s] = spec.includes(":") ? spec.split(":") : [undefined, spec];
    let found: Posting[] | null = null,
      used: Ats | undefined,
      refused = "";
    for (const ats of a ? [a as Ats] : ORDER) {
      try {
        found = await board(ats, s, name);
      } catch (e) {
        if (!(e instanceof BoardUnavailable)) throw e;
        // Keep probing: another ATS may be the real board.
        // Probed and only Workable refused: Workable is the last guess, so report a miss (noting Workable wasn't checked).
        if (a || ats !== "workable") refused = e.message;
        continue;
      }
      if (found) {
        used = ats;
        break;
      }
    }
    if (!found) {
      // UNAVAILABLE is not a miss: the host refused, so the board may exist. Rerun these lines later.
      const wkDown = !a && down.has("apply.workable.com");
      report.push(refused ? `UNAVAILABLE ${name}|${spec}  (${refused})` : `MISS ${name}|${spec}${wkDown ? "  (Workable not checked: unavailable)" : ""}`);
      continue;
    }
    found = dedupe(found);
    const keep = all ? found : found.filter((p) => p.location && ENG.test(p.title) && !EXCLUDE.test(p.title));
    keep.forEach((p) => (p.flags = flags(p)));
    // Probed (no ats: given): the slug may belong to a different company of the same name. Check the board before trusting it.
    report.push(`HIT  ${name}|${used}:${s}${a ? "" : " (probed: check it is this company)"}  total=${found.length} kept=${keep.length}`);
    out.push(...keep);
  }
  writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(report.join("\n"));
  for (const p of out) console.log(`${p.company} | ${p.title} | ${p.location} | ${p.posted_at ?? "?"} | ${p.salary ?? ""} | ${p.flags.join(",")} | ${p.url}`);
}
// realpath: the skill may be run through the .claude/skills symlink
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
