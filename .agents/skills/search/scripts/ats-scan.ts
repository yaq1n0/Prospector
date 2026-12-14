// Scan public ATS job boards for UK/remote engineering roles.
// usage: pnpm tsx .agents/skills/search/scripts/ats-scan.ts <companies.txt> <out.json> [--all] [--exclude <regex>]
//   companies.txt: one per line `Company Name|slug` (probe greenhouse, ashby, lever, lever-eu, workable in that order)
//                  or `Company Name|ats:slug` to skip probing (ats = greenhouse|ashby|lever|lever-eu|workable, or a
//                  feed ATS from feeds.ts: teamtailor|pinpoint|bamboohr|personio|workday, never probed); `#` comments.
//                  The candidate's list is .agents/skills/search/.local/targets.txt (gitignored), never tracked.
//   --all: keep every posting (skip title/location filters).
//   --exclude <regex>: case-insensitive title regex to drop (replaces the default, which drops only non-engineering
//                  functions). Put the candidate's level/specialty filter here (see .agents/skills/search/.local/learned.md).
// Writes full normalised postings (with plain-text description) to out.json; prints a compact table + board hit/miss.
// `location` is reduced to the profile-relevant parts (src/location.ts; raw ATS text in `rawLocation`);
// `posted_at` is the ATS publish date as YYYY-MM-DD (per-ATS field noted in board()).
// Report lines: HIT (board found), MISS (no board at that slug), BAD-ATS (unknown ATS name: fix the line), UNAVAILABLE (the host kept rate-limiting or failing after
// backoff, or blocked us with a 403 / bot check; rerun those lines, ideally later, never in parallel with another scan).
// ~1 req/sec per host; no auth, no personal headers. Importable: exports board() (throws BoardUnavailable),
// get()/getText() (the shared per-host limiter and backoff) and toDate().
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { relevantLocation, UK_CITIES } from "../../../../src/location";
import { feed, FEEDS, type FeedAts } from "./feeds";

/** The big four are probed by slug; feed ATSs (feeds.ts) need an explicit `ats:slug`. */
export type Ats = "greenhouse" | "ashby" | "lever" | "lever-eu" | "workable" | FeedAts;
const ORDER: Ats[] = ["greenhouse", "ashby", "lever", "lever-eu", "workable"];
/** The ATS named in an `ats:slug` line (any case), or undefined when it isn't one we read (a typo must never fall
 *  through to another ATS's request). */
export function atsOf(name: string): Ats | undefined {
  const a = name.trim().toLowerCase();
  return [...ORDER, ...(FEEDS as Ats[])].includes(a as Ats) ? (a as Ats) : undefined;
}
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

/**
 * Unknown, not a miss: the host kept refusing (HTTP 429/5xx, network errors, or a JSON API answering non-JSON) after
 * retries, blocked us (403 or a bot challenge page), or asked us to come back later than we will wait (`retryAfterS`).
 * `host` is the host that refused; `down` says its provider is now refused for every URL (see getText()).
 */
export class BoardUnavailable extends Error {
  constructor(
    message: string,
    readonly host?: string,
    readonly retryAfterS?: number,
    readonly blocked = false,
    readonly down = false,
  ) {
    super(message);
  }
  /** Waiting minutes won't help (blocked, or a Retry-After past the cap): record it and rerun later. */
  get later(): boolean {
    return this.blocked || this.retryAfterS !== undefined;
  }
}

/**
 * Limiter/down-list key: the provider for ATSs that give each company its own subdomain (acme.teamtailor.com,
 * acme.wd3.myworkdayjobs.com), so spacing and a provider-wide refusal are shared across companies; else the host.
 */
const PROVIDERS = ["teamtailor.com", "jobs.personio.de", "pinpointhq.com", "bamboohr.com", "myworkdayjobs.com"];
export const limitKey = (host: string) => PROVIDERS.find((d) => host === d || host.endsWith(`.${d}`)) ?? host;
/**
 * Down-list key: the limiter key, except that Workable's v3 board API is refused on its own (Retry-After of hours to a
 * day) while its v1 widget on the same host keeps answering, so a v3 refusal mustn't stop widget reads. Spacing stays
 * per host (limitKey).
 */
const downKey = (url: URL) => (url.host === "apply.workable.com" && url.pathname.startsWith("/api/v3/") ? "apply.workable.com v3" : limitKey(url.host));
const keysOf = (host: string) => [...new Set([...down.keys(), ...failed.keys()])].filter((k) => k === limitKey(host) || k.startsWith(`${limitKey(host)} `));

/** Next free request slot per limiter key (ms epoch). */
const next: Record<string, number> = {};
/** Keys refused past the backoff in this process: later calls fail at once rather than waiting again. */
const down = new Map<string, BoardUnavailable>();
/** Different URLs that failed past the backoff in a row, per key (a success resets it). */
const failed = new Map<string, Set<string>>();
/** This many different URLs failing in a row mark the key down; one bad URL doesn't take its host down. */
const DOWN_AFTER = 3;
/** Let a long-running caller (ats-sweep.ts) try a refused host again after waiting it out. */
export function retryHost(host: string): void {
  for (const k of keysOf(host)) {
    down.delete(k);
    failed.delete(k);
  }
}
/** Whether any part of the host (for Workable: the widget or v3) is refused. */
export const isDown = (host: string) => keysOf(host).some((k) => down.has(k));
/** Forget every limiter slot, failure and down mark (tests: each starts from a fresh process's state). */
export function resetLimiter(): void {
  for (const k of Object.keys(next)) delete next[k];
  down.clear();
  failed.clear();
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Take the key's next request slot now (synchronously, so concurrent callers never share one), then wait for it. */
async function slot(key: string): Promise<void> {
  // Workday: kept at 1 per 4 s. Most of its 429s turned out to be Cloudflare bot challenges (see getText()), not rate
  // limits, so the gap was never tested as the cause; don't shorten it without checking for real rate-limit 429s.
  const gap = key === "myworkdayjobs.com" ? 4000 : 1100;
  const at = Math.max(Date.now(), next[key] ?? 0);
  next[key] = at + gap;
  if (at > Date.now()) await sleep(at - Date.now());
}
/** Waits between attempts after a refusal; a longer Retry-After wins. One over MAX_WAIT_S gives up at once. */
const BACKOFF_S = [5, 20, 60, 120];
const MAX_WAIT_S = 120;
/** A WAF/bot check served with HTTP 200 instead of the board (Cloudflare, Akamai): the board may exist, so not a miss. */
export const isChallenge = (body: string) =>
  /<title>\s*(just a moment|attention required|access denied|security check)/i.test(body.slice(0, 5000)) || /_cf_chl_opt/.test(body.slice(0, 20000));
/** Retry-After in seconds, from either form (delta-seconds or an HTTP date); NaN when absent or unreadable. */
export function retryAfterS(h: string | null | undefined, now = Date.now()): number {
  if (!h?.trim()) return NaN;
  if (/^\s*\d+\s*$/.test(h)) return Number(h);
  const t = Date.parse(h);
  return Number.isNaN(t) ? NaN : Math.max(0, Math.round((t - now) / 1000));
}

/**
 * Body text from a public endpoint, through the per-provider limiter (~1 req/sec; Workday ~1 per 4 s) and backoff.
 * null = nothing there (404 and other 4xx except 403/429). Throws BoardUnavailable when the host is rate-limiting,
 * failing or blocking: the caller must not read that as "no board". `check(text)`: false makes a 200 body a failure
 * (retried like a 5xx). Several scanner processes at once share no limiter: run one at a time.
 */
export async function getText(url: string, opts: { body?: unknown; accept?: string; check?: (text: string) => boolean } = {}): Promise<string | null> {
  const u = new URL(url);
  const host = u.host;
  const key = limitKey(host);
  const dk = downKey(u);
  const refused = down.get(dk);
  if (refused) throw refused;
  const headers: Record<string, string> = { "User-Agent": "job-board-reader/0.1", Accept: opts.accept ?? "*/*" };
  let why = "";
  for (let attempt = 0; attempt <= BACKOFF_S.length; attempt++) {
    await slot(key);
    let res: Response | undefined;
    try {
      res = await fetch(
        url,
        opts.body === undefined
          ? { headers }
          : { method: "POST", body: JSON.stringify(opts.body), headers: { ...headers, "Content-Type": "application/json" } },
      );
    } catch (e) {
      why = (e as Error).message;
    }
    if (res) {
      // Cloudflare's bot check, whatever the status (Workday serves it as a 429): a block, not a rate limit, so
      // backing off doesn't help.
      if (res.headers.get("cf-mitigated") === "challenge") throw challenged(dk, host, url, `HTTP ${res.status} bot challenge`);
      if (res.ok) {
        // A body cut off mid-read is a host failure (retry), not a missing board.
        const text = await res.text().catch((e: Error) => {
          why = `body: ${e.message}`;
          return undefined;
        });
        if (text !== undefined) {
          if (isChallenge(text)) throw challenged(dk, host, url, "bot challenge page");
          if (!opts.check || opts.check(text)) {
            failed.delete(dk);
            return text;
          }
          why = "HTTP 200 with an unexpected (non-JSON) body";
        }
      } else if (res.status === 403) {
        // A WAF/bot block, usually for longer than our backoff: retryable later, not a miss. Per URL, not the host.
        throw new BoardUnavailable(`${host}: HTTP 403`, host, undefined, true);
      } else if (res.status !== 429 && res.status < 500) {
        failed.delete(dk);
        return null;
      } else why = `HTTP ${res.status}`;
    }
    const ra = retryAfterS(res?.headers.get("retry-after"));
    if (ra > MAX_WAIT_S) {
      const e = new BoardUnavailable(`${host}: ${why} (Retry-After ${Math.round(ra / 60)} min)`, host, ra, false, true);
      down.set(dk, e);
      throw e;
    }
    if (attempt === BACKOFF_S.length) break;
    const s = Math.min(Math.max(BACKOFF_S[attempt], Number.isFinite(ra) ? ra : 0), MAX_WAIT_S);
    console.error(`${host}: ${why}, retrying in ${s}s`);
    // Back off the whole provider, not just this URL: no other caller gets a slot before this one's retry.
    next[key] = Math.max(next[key] ?? 0, Date.now() + s * 1000);
    await sleep(s * 1000);
  }
  // One URL failing past the backoff is that URL's problem; several different ones in a row are the host's.
  const urls = failed.get(dk) ?? new Set<string>();
  urls.add(url);
  failed.set(dk, urls);
  const isHostDown = urls.size >= DOWN_AFTER;
  const e = new BoardUnavailable(`${host}: ${why}`, host, undefined, false, isHostDown);
  if (isHostDown) down.set(dk, e);
  throw e;
}

/**
 * A bot challenge on this URL. Per URL at first; DOWN_AFTER different URLs challenged in a row mark the whole key down
 * (blocked), so the rest of that provider's queue is recorded unavailable without sending more requests.
 */
function challenged(key: string, host: string, url: string, why: string): BoardUnavailable {
  const urls = failed.get(key) ?? new Set<string>();
  urls.add(url);
  failed.set(key, urls);
  const e = new BoardUnavailable(`${host}: ${why}`, host, undefined, true, urls.size >= DOWN_AFTER);
  if (e.down) down.set(key, e);
  return e;
}

const isJson = (t: string) => {
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
};

/**
 * JSON from a public ATS endpoint (getText()). A complete non-JSON answer is null (no board) only with `htmlIsMiss`
 * (Pinpoint, BambooHR: a missing subdomain serves the provider's marketing page). The big four's JSON APIs answer a
 * missing board with 404, so a 200 non-JSON body from them is a failure (retried, then BoardUnavailable).
 */
export async function get(url: string, body?: unknown, opts: { htmlIsMiss?: boolean } = {}): Promise<any | null> {
  const text = await getText(url, { body, accept: "application/json", check: opts.htmlIsMiss ? undefined : isJson });
  if (text === null) return null;
  try {
    return JSON.parse(text);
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

type Raw = Omit<Posting, "company" | "ats" | "slug" | "flags" | "location" | "rawLocation"> & {
  locs: (string | undefined)[];
  workplace?: string;
  /** The posting's own employer, when the feed names one (Personio subcompany). */
  company?: string;
};

const FOREIGN_LIST =
  /, ?(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b|united states|\busa?\b|canada|india|germany|france|spain|netherlands|poland|portugal|brazil|mexico|singapore|japan|australia|israel|(?<!northern )ireland|sweden|denmark|switzerland|italy|argentina|colombia|philippines|romania|ukraine|czech|austria|belgium|finland|norway|china|korea|uae|dubai|south africa|new york|san francisco|seattle|toronto|bangalore|bengaluru|berlin|paris|amsterdam|madrid|lisbon|warsaw|tel aviv|sydney|tokyo/i;
const UK_HINT = new RegExp(`united kingdom|\\buk\\b|england|scotland|wales|northern ireland|emea|europe|remote|\\b(${UK_CITIES.join("|")})\\b`, "i");
/** A list location plainly outside the UK ("San Francisco, CA", "Berlin, Germany"): skip its detail call. Blank,
 *  ambiguous ("2 Locations") and UK ones ("Manchester") are not elsewhere. */
export const elsewhere = (loc = "") => FOREIGN_LIST.test(loc) && !UK_HINT.test(loc);

/**
 * Every posting on one board, or null if there is no board. `pre(title, posted_at)`: optional cheap prefilter for big
 * sweeps; where the ATS lists without descriptions (Greenhouse), only postings passing it get their full detail fetched
 * (the rest come back with empty text and the list's location, to be filtered out by the caller).
 */
export async function board(ats: Ats, slug: string, company: string, pre?: (title: string, posted_at?: string) => boolean): Promise<Posting[] | null> {
  const P = ({ locs, workplace, company: own, ...p }: Raw): Posting => ({
    company: own || company,
    ats,
    slug,
    flags: [],
    ...p,
    location: relevantLocation(locs, workplace),
    rawLocation: [...locs, workplace].filter(Boolean).join("; "),
  });
  if (atsOf(ats) !== ats) throw new Error(`unknown ATS "${ats}" (expected one of ${[...ORDER, ...FEEDS].join(", ")})`);
  if ((FEEDS as string[]).includes(ats)) {
    const raws = await feed(ats as FeedAts, slug);
    return raws && raws.map(P);
  }
  if (ats === "greenhouse") {
    if (pre) {
      // Without content the list is small and fast; `offices` (where real cities often are) only come with detail.
      const l = await get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
      if (!l?.jobs) return null;
      const out: Posting[] = [];
      for (const j of l.jobs) {
        const posted_at = toDate(j.first_published ?? j.updated_at);
        // A list location that is plainly elsewhere ("San Francisco, CA", "Berlin, Germany") skips the detail call.
        const det =
          pre(j.title, posted_at) && !elsewhere(j.location?.name) ? await get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${j.id}`) : null;
        const x = det ?? j;
        out.push(
          P({
            id: String(j.id),
            title: j.title,
            url: j.absolute_url,
            locs: [x.location?.name, ...(x.offices ?? []).map((o: any) => o.name)],
            posted_at,
            text: strip(det?.content),
          }),
        );
      }
      return out;
    }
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
  // Workable: try the v1 widget first (?details=true has descriptions, and it isn't rate-limited the way v3 is: v3
  // answered 429 with Retry-After of 8+ hours after a few hundred calls). The widget sometimes returns [] for a live
  // board, so an empty widget falls through to v3. posted_at: widget `published_on`, v3 `published`.
  const w = await get(`https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`);
  if (w?.jobs?.length)
    return w.jobs.map((j: any) =>
      P({
        id: j.shortcode,
        title: j.title,
        url: `https://apply.workable.com/${slug}/j/${j.shortcode}/`,
        locs: (j.locations?.length ? j.locations.filter((l: any) => !l.hidden) : [j]).map((l: any) => [l.city, l.country].filter(Boolean).join(", ")),
        workplace: j.telecommuting ? "remote" : undefined,
        posted_at: toDate(j.published_on ?? j.created_at),
        text: strip(j.description),
      }),
    );
  // v3 list has no description, so `text` is empty: open the posting to vet it.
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

export function flags(p: Posting): string[] {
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

/** One posting per role: some boards list the same role once per country. Same title + description = same role; locations merge.
 *  The merged posting keeps a UK-relevant copy's id, url and date over a foreign copy's. */
export function dedupe(ps: Posting[]): Posting[] {
  const byKey = new Map<string, Posting>();
  /** Whether a kept posting's posted_at came from a UK-relevant copy. */
  const datedUk = new Map<Posting, boolean>();
  for (const p of ps) {
    const key = `${p.title.trim().toLowerCase()}\n${p.text}`;
    const seen = byKey.get(key);
    if (!seen || !p.text) {
      byKey.set(seen ? `${key}\n${p.id}` : key, p); // empty text (Workable lists) can't be compared: keep it
      datedUk.set(p, Boolean(p.location && p.posted_at));
      continue;
    }
    const locs = [seen.location, p.location].flatMap((l) => l.split("; ")).filter(Boolean);
    // Keep a UK-relevant requisition's id/url (the ledger records it), not a foreign one listed first.
    if (!seen.location && p.location) Object.assign(seen, { id: p.id, url: p.url, salary: p.salary ?? seen.salary });
    seen.location = [...new Set(locs)].join("; ");
    seen.rawLocation = [seen.rawLocation, p.rawLocation].filter(Boolean).join("; ");
    // Date: a UK-relevant copy's beats a foreign copy's (a UK re-post mustn't inherit an old foreign date and miss
    // --since); among copies of the same kind, the earliest.
    const ukDate = datedUk.get(seen) ?? false,
      pUk = Boolean(p.location && p.posted_at);
    if (p.posted_at && (pUk !== ukDate ? pUk : !seen.posted_at || p.posted_at < seen.posted_at)) {
      seen.posted_at = p.posted_at;
      datedUk.set(seen, pUk);
    }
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
    const i = spec.indexOf(":");
    const [given, s] = i >= 0 ? [spec.slice(0, i), spec.slice(i + 1)] : [undefined, spec];
    const a = given === undefined ? undefined : atsOf(given);
    if (given !== undefined && !a) {
      report.push(`BAD-ATS ${name}|${spec}  (unknown ATS "${given}": not read)`);
      continue;
    }
    let found: Posting[] | null = null,
      used: Ats | undefined,
      refused = "";
    for (const ats of a ? [a] : ORDER) {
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
      const wkDown = !a && isDown("apply.workable.com");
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
