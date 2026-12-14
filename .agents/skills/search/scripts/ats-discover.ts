// Discover every public ATS board (not just companies we thought of) from the Common Crawl URL index.
// usage: pnpm tsx .agents/skills/search/scripts/ats-discover.ts <out.txt> [--crawls 6] [--feeds]
//   --feeds: discover feed-ATS boards instead (feeds.ts: Teamtailor, Pinpoint, BambooHR, Personio, Workday), which
//            live on per-company subdomains, so the index is searched by domain.
// Writes `<slug>|<ats>:<slug>` lines (the company name is unknown until the board is read), sorted, deduplicated,
// ready for ats-sweep.ts. Reads the newest N crawls (each ~monthly) for each ATS host: a board that no crawl has seen
// is not found, so union several crawls and also add the targets list (ats-sweep.ts takes several inputs).
// No personal data in requests; ~1 req/sec to index.commoncrawl.org, retrying its frequent 502/503s.
import { writeFileSync } from "node:fs";

type Ats = "greenhouse" | "ashby" | "lever" | "lever-eu" | "workable" | "teamtailor" | "pinpoint" | "bamboohr" | "personio" | "workday";
/** Host prefix -> ATS. Greenhouse EU boards answer on the normal API host. */
const HOSTS: [string, Ats][] = [
  ["boards.greenhouse.io", "greenhouse"],
  ["job-boards.greenhouse.io", "greenhouse"],
  ["job-boards.eu.greenhouse.io", "greenhouse"],
  ["boards.eu.greenhouse.io", "greenhouse"],
  ["jobs.ashbyhq.com", "ashby"],
  ["jobs.lever.co", "lever"],
  ["jobs.eu.lever.co", "lever-eu"],
  ["apply.workable.com", "workable"],
];
/** Feed ATSs: per-company subdomain of these domains. */
const FEED_DOMAINS: [string, Ats][] = [
  ["teamtailor.com", "teamtailor"],
  ["pinpointhq.com", "pinpoint"],
  ["bamboohr.com", "bamboohr"],
  ["jobs.personio.de", "personio"],
  ["myworkdayjobs.com", "workday"],
];
const NOT_SUB = new Set([
  "www",
  "app",
  "api",
  "career",
  "careers",
  "jobs",
  "help",
  "support",
  "status",
  "docs",
  "blog",
  "marketplace",
  "partners",
  "community",
  "developers",
  "developer",
  "cdn",
  "assets",
  "static",
  "go",
  "info",
  "en",
  "de",
  "impl",
  "wd1",
  "wd3",
  "wd5",
  "wd103",
  "wd503",
]);

/** Feed-ATS slug from a captured URL: the subdomain; for Workday `<tenant>.<wdN>/<site>`. Exported for tests. */
export function feedSlugOf(raw: string, ats: Ats): string | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  const parts = u.hostname.toLowerCase().split(".");
  if (ats === "workday") {
    // <tenant>.<wdN>.myworkdayjobs.com/[<locale>/]<site>/...
    if (parts.length !== 4 || !/^wd\d+$/.test(parts[1])) return undefined;
    const segs = u.pathname.split("/").filter(Boolean);
    const site = /^[a-z]{2}-[A-Z]{2}$/.test(segs[0] ?? "") ? segs[1] : segs[0];
    if (!site || ["wday", "job", "jobs"].includes(site.toLowerCase()) || !/^[A-Za-z0-9_-]+$/.test(site)) return undefined;
    return `${parts[0]}.${parts[1]}/${site}`;
  }
  const depth = ats === "personio" ? 4 : 3; // x.jobs.personio.de vs x.teamtailor.com
  if (parts.length !== depth || NOT_SUB.has(parts[0])) return undefined;
  return clean(parts[0]);
}

/** First path segments that are ATS pages, not boards. */
const NOT_SLUG = new Set([
  "embed",
  "api",
  "v1",
  "v2",
  "v3",
  "static",
  "assets",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  "j",
  "careers",
  "jobs",
  "oauth",
  "users",
  "login",
  "_next",
  "cdn-cgi",
  "boards",
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;
/** Body, or null for no captures (404) or a page the index kept failing on (logged as GAVE UP). */
async function get(url: string): Promise<string | null> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const wait = last + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    try {
      const res = await fetch(url, { headers: { "User-Agent": "job-board-reader/0.1" }, signal: AbortSignal.timeout(120_000) });
      if (res.ok) return await res.text(); // await: a body cut off mid-read must hit the catch
      if (res.status === 404) return null; // no captures for this host in this crawl
      console.error(`${res.status} ${url}`);
    } catch (e) {
      console.error(`${(e as Error).message} ${url}`);
    }
    await sleep(Math.min(60_000, 5000 * (attempt + 1)));
  }
  console.error(`GAVE UP ${url}`); // recorded in the log: that page's boards are missing from this crawl
  return null;
}

/** The board slug a captured URL belongs to, or undefined. Exported for tests. */
export function slugOf(raw: string, host: string): string | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  // boards.greenhouse.io/embed/job_board?for=<slug> and ...?token=...&for=<slug>
  const forParam = u.searchParams.get("for");
  if (host.includes("greenhouse") && forParam) return clean(forParam);
  const seg = decodeURIComponent(u.pathname.split("/")[1] ?? "");
  if (!seg || NOT_SLUG.has(seg.toLowerCase())) return undefined;
  return clean(seg);
}
function clean(s: string): string | undefined {
  const t = s.trim().toLowerCase();
  // Slugs are short tokens; Ashby allows dots and %20-free names (checkout.com).
  return /^[a-z0-9][a-z0-9._-]{0,80}$/.test(t) ? t : undefined;
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const out = args[0];
  if (!out) {
    console.error("usage: ats-discover.ts <out.txt> [--crawls 6]");
    process.exit(2);
  }
  const ci = args.indexOf("--crawls");
  const n = ci >= 0 ? Number(args[ci + 1]) : 6;
  const info = JSON.parse((await get("https://index.commoncrawl.org/collinfo.json")) ?? "[]") as { id: string }[];
  const crawls = info.slice(0, n).map((c) => c.id);
  const feeds = args.includes("--feeds");
  const targets: [string, Ats][] = feeds ? FEED_DOMAINS : HOSTS;
  const found = new Map<string, Ats>(); // `${ats}:${slug}`
  for (const crawl of crawls) {
    for (const [host, ats] of targets) {
      const base = feeds
        ? `https://index.commoncrawl.org/${crawl}-index?url=${host}&matchType=domain&output=json&fl=url`
        : `https://index.commoncrawl.org/${crawl}-index?url=${host}/*&output=json&fl=url`;
      const meta = await get(`${base}&showNumPages=true`);
      if (!meta) continue;
      let pages = 0;
      try {
        pages = (JSON.parse(meta) as { pages: number }).pages;
      } catch {
        console.error(`GAVE UP ${base} (bad page count: ${meta.slice(0, 80)})`);
      }
      let before = found.size;
      for (let p = 0; p < pages; p++) {
        // The index sometimes cuts a body short: retry, then keep whatever lines parsed.
        for (let tries = 0; tries < 3; tries++) {
          const body = await get(`${base}&page=${p}`);
          let broken = false;
          for (const line of body?.split("\n") ?? []) {
            if (!line) continue;
            let url: string;
            try {
              url = (JSON.parse(line) as { url: string }).url;
            } catch {
              broken = true;
              continue;
            }
            const slug = feeds ? feedSlugOf(url, ats) : slugOf(url, host);
            if (slug) found.set(`${ats}:${slug}`, ats);
          }
          if (!broken) break;
          console.error(`truncated ${base}&page=${p}${tries === 2 ? " (GAVE UP: partial)" : ", retrying"}`);
        }
      }
      console.error(`${crawl} ${host}: ${pages} pages, +${found.size - before} boards (total ${found.size})`);
      before = found.size;
      write(out, crawls, found);
    }
  }
  console.log(`${write(out, crawls, found)} boards -> ${out}`);
}
/** Rewritten after every host so a crash keeps what was found. */
function write(out: string, crawls: string[], found: Map<string, Ats>): number {
  const lines = [...found.keys()].sort().map((k) => `${k.split(":").slice(1).join(":")}|${k}`);
  writeFileSync(out, `# Common Crawl ${crawls.join(", ")}\n${lines.join("\n")}\n`);
  return lines.length;
}
if (process.argv[1]?.endsWith("ats-discover.ts")) main();
