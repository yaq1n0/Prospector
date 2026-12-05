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
// ~1 req/sec per host; no auth, no personal headers. Importable: exports board() and toDate().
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

const last: Record<string, number> = {};
async function get(url: string, body?: unknown): Promise<any | null> {
  const host = new URL(url).host;
  const wait = (last[host] ?? 0) + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last[host] = Date.now();
  try {
    const res = await fetch(
      url,
      body === undefined
        ? { headers: { "User-Agent": "job-board-reader/0.1", Accept: "application/json" } }
        : {
            method: "POST",
            body: JSON.stringify(body),
            headers: { "User-Agent": "job-board-reader/0.1", Accept: "application/json", "Content-Type": "application/json" },
          },
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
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
  const d = await get(`https://apply.workable.com/api/v3/accounts/${slug}/jobs`, {});
  if (!d?.results) return null;
  return d.results.map((j: any) =>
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

const ENG = /engineer|developer|\bsde\b|swe\b/i;
/** Default title exclude: titles with "engineer" that aren't software-engineering jobs. Level filters are per candidate (--exclude). */
const DEFAULT_EXCLUDE = /\b(sales|solutions?|support|recruit|data scientist|analyst|hardware|network|it\b)/i;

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
  if (/security clearance|sc clearance|\bdv\b clearance/.test(t)) f.push("clearance");
  return f;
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
      used: Ats | undefined;
    for (const ats of a ? [a as Ats] : ORDER) {
      found = await board(ats, s, name);
      if (found) {
        used = ats;
        break;
      }
    }
    if (!found) {
      report.push(`MISS ${name}|${spec}`);
      continue;
    }
    const keep = all ? found : found.filter((p) => p.location && ENG.test(p.title) && !EXCLUDE.test(p.title));
    keep.forEach((p) => (p.flags = flags(p)));
    report.push(`HIT  ${name}|${used}:${s}  total=${found.length} kept=${keep.length}`);
    out.push(...keep);
  }
  writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(report.join("\n"));
  for (const p of out) console.log(`${p.company} | ${p.title} | ${p.location} | ${p.posted_at ?? "?"} | ${p.salary ?? ""} | ${p.flags.join(",")} | ${p.url}`);
}
// realpath: the skill may be run through the .claude/skills symlink
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
