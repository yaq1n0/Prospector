// Readers for public ATS feeds beyond the big four, so boards on these systems are scanned instead of listed as
// unreachable. Called through board() in ats-scan.ts; same Posting shape, same ~1 req/sec per host limiter (get()).
//   teamtailor <sub>|<host> https://<sub>.teamtailor.com/jobs.rss, or a custom domain's /jobs.rss (pubDate, tt:locations)
//   pinpoint   <sub>        https://<sub>.pinpointhq.com/postings.json     (no publish date in the feed)
//   bamboohr   <sub>        https://<sub>.bamboohr.com/careers/list (+ /careers/<id>/detail for UK engineering titles)
//   personio   <sub>        https://<sub>.jobs.personio.de/xml              (createdAt)
//   workday    <tenant>.<wdN>/<site>   POST https://<tenant>.<wdN>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs
//                           listed whole (<= 300 postings) or searched for engineering words, then the detail of each engineering title not plainly
//                           outside the UK (startDate).
// Each returns null when the board doesn't exist. Feeds that only list titles fetch details only for titles that pass
// ENG, so the cost scales with engineering roles, not the board size.
import { elsewhere, ENG, get, getText, toDate } from "./ats-scan";

export type FeedAts = "teamtailor" | "pinpoint" | "bamboohr" | "personio" | "workday";
export const FEEDS: FeedAts[] = ["teamtailor", "pinpoint", "bamboohr", "personio", "workday"];
export type Raw = {
  /** The posting's own employer when the feed names one (Personio subcompany); else the board's company. */
  company?: string;
  id: string;
  title: string;
  url: string;
  locs: (string | undefined)[];
  workplace?: string;
  salary?: string;
  posted_at?: string;
  text: string;
};

const decode = (s = "") =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
export const html2text = (h = "") =>
  decode(h)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);

/** Company names some feeds carry (Teamtailor channel title, Personio subcompany), keyed `ats:slug`: see feedName(). */
const names = new Map<string, string>();
/** The company name the feed itself gave when it was last read in this process, if any (no extra request). */
export const feedName = (ats: FeedAts, slug: string): string | undefined => names.get(`${ats}:${slug}`);
const XML = "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8";

/** Workday search words, for tenants too big to list whole: together they must return every title ENG accepts
 *  (merged by externalPath). A tenant with at most WORKDAY_LIST_ALL postings is listed whole (blank search) instead. */
const WORKDAY_QUERIES = ["engineer", "developer", "software", "programmer", "SRE", "devops", "technical staff", "security", "full stack"];
const WORKDAY_MAX = 2000;
const WORKDAY_LIST_ALL = 300;

export async function feed(ats: FeedAts, slug: string): Promise<Raw[] | null> {
  if (ats === "teamtailor") {
    // A slug with a dot is a custom careers domain on Teamtailor (careers.acme.com).
    const xml = await getText(`https://${slug.includes(".") ? slug : `${slug}.teamtailor.com`}/jobs.rss`, { accept: XML });
    if (!xml?.includes("<rss")) return null;
    const channel = decode(tag(xml.split("<item")[0], "title")).trim();
    if (channel) names.set(`teamtailor:${slug}`, channel);
    return tags(xml, "item").map((it) => ({
      id: tag(it, "guid") ?? tag(it, "link") ?? "",
      title: decode(tag(it, "title")),
      url: tag(it, "link") ?? "",
      locs: tags(it, "tt:location").map((l) => [tag(l, "tt:city"), tag(l, "tt:country") ?? tag(l, "tt:name")].filter(Boolean).join(", ")),
      workplace: tag(it, "remoteStatus") === "fully" ? "remote" : tag(it, "remoteStatus"),
      posted_at: toDate(tag(it, "pubDate")),
      text: html2text(tag(it, "description")),
    }));
  }
  if (ats === "pinpoint") {
    const d = await get(`https://${slug}.pinpointhq.com/postings.json`, undefined, { htmlIsMiss: true });
    if (!d?.data) return null;
    return d.data.map((j: any) => ({
      id: String(j.id),
      title: j.title,
      url: j.url,
      locs: [[j.location?.city, j.location?.province, j.location?.name].filter(Boolean).join(", ")],
      workplace: j.workplace_type,
      salary:
        j.compensation_visible && j.compensation_minimum
          ? `${j.compensation_currency} ${j.compensation_minimum}-${j.compensation_maximum} ${j.compensation_frequency ?? ""}`.trim()
          : undefined,
      text: html2text([j.description, j.key_responsibilities, j.skills_knowledge_expertise, j.benefits].filter(Boolean).join(" ")),
    }));
  }
  if (ats === "bamboohr") {
    const d = await get(`https://${slug}.bamboohr.com/careers/list`, undefined, { htmlIsMiss: true });
    if (!d?.result) return null;
    const out: Raw[] = [];
    for (const j of d.result) {
      const raw: Raw = {
        id: String(j.id),
        title: j.jobOpeningName,
        url: `https://${slug}.bamboohr.com/careers/${j.id}`,
        locs: [[j.location?.city, j.location?.state, j.atsLocation?.country].filter(Boolean).join(", ")],
        workplace: j.isRemote ? "remote" : undefined,
        text: "",
      };
      if (ENG.test(raw.title)) {
        const det = (await get(`https://${slug}.bamboohr.com/careers/${j.id}/detail`, undefined, { htmlIsMiss: true }))?.result?.jobOpening;
        if (det) {
          raw.locs = [[det.location?.city, det.location?.addressCountry].filter(Boolean).join(", ")];
          raw.posted_at = toDate(det.datePosted);
          raw.text = html2text(det.description);
          raw.salary = det.compensation ?? undefined;
        }
      }
      out.push(raw);
    }
    return out;
  }
  if (ats === "personio") {
    const xml = await getText(`https://${slug}.jobs.personio.de/xml`, { accept: XML });
    if (!xml?.includes("<workzag-jobs")) return null;
    const positions = tags(xml, "position");
    const sub = (p: string) => decode(tag(p, "subcompany")).trim() || undefined;
    const first = positions.map(sub).find(Boolean);
    if (first) names.set(`personio:${slug}`, first);
    return positions.map((p) => ({
      company: sub(p),
      id: tag(p, "id") ?? "",
      title: decode(tag(p, "name")),
      url: `https://${slug}.jobs.personio.de/job/${tag(p, "id")}`,
      locs: [tag(p, "office"), ...tags(tag(p, "additionalOffices") ?? "", "office")],
      posted_at: toDate(tag(p, "createdAt")),
      text: html2text(tags(p, "value").join(" ")),
    }));
  }
  // workday: slug = "<tenant>.<wdN>/<site>"
  const [hostPart, site] = slug.split("/");
  const tenant = hostPart?.split(".")[0];
  if (!tenant || !site) return null;
  const base = `https://${hostPart}.myworkdayjobs.com/wday/cxs/${tenant}/${site}`;
  const seen = new Map<string, any>();
  const search = (searchText: string, offset: number) => get(`${base}/jobs`, { appliedFacets: {}, limit: 20, offset, searchText });
  // A blank search first: it says whether the board exists and how big it is.
  const all = await search("", 0);
  if (!all?.jobPostings) return null;
  const size = Number(all.total) || 0;
  for (const q of size <= WORKDAY_LIST_ALL ? [""] : WORKDAY_QUERIES) {
    // CXS gives a reliable `total` only on the first page (later pages often say 0): keep the first one.
    let total = 0;
    for (let offset = 0; ; offset += 20) {
      if (offset >= WORKDAY_MAX) {
        console.error(`workday ${slug} "${q}": stopped at ${WORKDAY_MAX} of ${total} results`);
        break;
      }
      const d = q === "" && offset === 0 ? all : await search(q, offset);
      if (!d?.jobPostings) break;
      if (offset === 0) total = Number(d.total) || 0;
      for (const j of d.jobPostings) if (ENG.test(j.title ?? "")) seen.set(j.externalPath, j);
      if (!d.jobPostings.length || offset + 20 >= total) break;
    }
  }
  const out: Raw[] = [];
  for (const [path, j] of seen) {
    // Skip details only for postings plainly elsewhere ("San Francisco, CA"); UK, blank and "2 Locations" get read.
    if (elsewhere(j.locationsText) && !/london|united-kingdom|\buk\b/i.test(path)) continue;
    const det = (await get(`${base}${path}`))?.jobPostingInfo;
    if (!det) continue;
    out.push({
      id: det.jobReqId ?? path,
      title: det.title,
      url: det.externalUrl ?? `https://${hostPart}.myworkdayjobs.com/${site}${path}`,
      locs: [det.location, ...(det.additionalLocations ?? []), det.country?.descriptor],
      workplace: det.remoteType,
      posted_at: toDate(det.startDate),
      text: html2text(det.jobDescription),
    });
  }
  return out;
}
