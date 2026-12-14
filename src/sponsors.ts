// UK Home Office "Register of licensed sponsors: workers", cached as timestamped CSVs in .agents/.local/sponsors/.
// CSV columns (checked 2026-12-02): Organisation Name, Town/City, County, Type & Rating, Route.
// Route values include "Skilled Worker" (the one we care about), "Global Business Mobility: ...", "Creative Worker", ...
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_DATA } from "./config";
import type { SponsorStatus } from "./types";

export const PAGE_URL = "https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers";
const HEADERS = { "User-Agent": "prospector" }; // no personal info in requests
const KEEP = 3;
export const STALE_DAYS = 7;
const ROUTE = "Skilled Worker";

export function sponsorsDir(): string {
  return process.env.SPONSORS_DIR ? resolve(process.env.SPONSORS_DIR) : resolve(AGENT_DATA, "sponsors");
}

// ---------- files ----------

/** sponsors-20261202T093000Z.csv: ISO 8601 basic format, UTC (no colons, so filename-safe everywhere; sorts by time).
 *  The timestamp is when we pulled it, used for staleness. */
const FILE_RE = /^sponsors-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.csv$/;

export function newestFile(): { path: string; pulledAt: Date } | undefined {
  const dir = sponsorsDir();
  if (!existsSync(dir)) return undefined;
  const name = readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .sort()
    .at(-1);
  if (!name) return undefined;
  const [, y, mo, d, hh, mm, ss] = name.match(FILE_RE)!;
  return { path: join(dir, name), pulledAt: new Date(`${y}-${mo}-${d}T${hh}:${mm}:${ss}Z`) };
}

export function ageDays(pulledAt: Date, now = new Date()): number {
  return (now.getTime() - pulledAt.getTime()) / 86_400_000;
}

/** Scrape the publication page for the current CSV link (it changes on every republish), download it, prune old files. */
export async function pull(): Promise<{ path: string; url: string; rows: number }> {
  const page = await fetchText(PAGE_URL);
  const url = page.match(/https:\/\/assets\.publishing\.service\.gov\.uk\/[^"'\s]+\.csv/)?.[0];
  if (!url) throw new Error(`no CSV link found on ${PAGE_URL}; the page layout may have changed`);
  const csv = await fetchText(url);
  if (!csv.startsWith("Organisation Name,")) throw new Error(`unexpected CSV header from ${url}: ${csv.slice(0, 80)}`);
  const dir = sponsorsDir();
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z"; // 20261202T093000Z
  const path = join(dir, `sponsors-${stamp}.csv`);
  writeFileSync(path, csv);
  const files = readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .sort();
  for (const f of files.slice(0, -KEEP)) rmSync(join(dir, f));
  return { path, url, rows: parseCsv(csv).length - 1 };
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res.text();
}

// ---------- parsing ----------

/** Minimal RFC 4180 parser (quoted fields, "" escapes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface Org {
  name: string;
  town: string;
  county: string;
  ratings: string[]; // "Type & Rating" values, e.g. "Worker (A rating)"
  routes: string[];
  tokens: string[]; // normalised name tokens
  key: string; // tokens joined without spaces
  bigrams: Set<string>;
}

/** One entry per organisation name that holds a Skilled Worker licence (routes/ratings merged across its rows). */
export function buildRegister(csv: string): Org[] {
  const [header, ...rows] = parseCsv(csv);
  const col = (n: string) => {
    const i = header.findIndex((h) => h.trim() === n);
    if (i < 0) throw new Error(`sponsor CSV is missing column "${n}" (got: ${header.join(", ")})`);
    return i;
  };
  const [cName, cTown, cCounty, cRating, cRoute] = ["Organisation Name", "Town/City", "County", "Type & Rating", "Route"].map(col);
  const byName = new Map<string, Org>();
  for (const r of rows) {
    const name = r[cName]?.trim();
    if (!name) continue;
    let org = byName.get(name);
    if (!org) {
      const tokens = normalise(name);
      const key = tokens.join("");
      org = { name, town: r[cTown].trim(), county: r[cCounty].trim(), ratings: [], routes: [], tokens, key, bigrams: bigrams(key) };
      byName.set(name, org);
    }
    const route = r[cRoute].trim();
    const rating = r[cRating].trim();
    if (!org.routes.includes(route)) org.routes.push(route);
    if (!org.ratings.includes(rating)) org.ratings.push(rating);
  }
  return [...byName.values()].filter((o) => o.routes.includes(ROUTE));
}

export function loadRegister(path: string): Org[] {
  return buildRegister(readFileSync(path, "utf8"));
}

// ---------- matching ----------

/** Legal-form and filler words that differ between trading and registered names. */
const SUFFIXES = new Set([
  "the",
  "ltd",
  "limited",
  "plc",
  "llp",
  "llc",
  "inc",
  "incorporated",
  "corp",
  "corporation",
  "co",
  "company",
  "uk",
  "gb",
  "group",
  "holdings",
  "holding",
  "technologies",
  "technology",
  "gmbh",
]);

export function normalise(name: string): string[] {
  const tokens = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "") // "Nestlé" -> "Nestle"
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const kept = tokens.filter((t) => !SUFFIXES.has(t));
  return kept.length ? kept : tokens; // "The Group Ltd" shouldn't normalise to nothing
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/**
 * Score 0..1 of how likely `org` is the company called `query`.
 *  1.0        same after normalisation ("Acme Widgets" = "Acme Widgets Ltd", "AcmeWidgets" = "Acme Widgets")
 *  0.7-0.85   query is the leading word(s) of the registered name ("Globex" -> "Globex Bank Ltd"), minus 0.05 per extra word
 *  0.85       query is the trading name in "<legal name> t/a <query>"
 *  0.6-0.75   query (5+ characters) appears later in the registered name ("Moneybox" -> "Digital Moneybox Limited")
 *  <= 0.8     otherwise 0.8 x max(word overlap (Jaccard), character-bigram similarity (Dice)) — catches typos/reorders
 */
export function score(q: { tokens: string[]; key: string; bigrams: Set<string> }, org: Org): number {
  if (q.key === org.key) return 1;
  const n = q.tokens.length;
  if (org.tokens.length > n && q.tokens.every((t, i) => org.tokens[i] === t)) {
    return Math.max(0.7, 0.9 - 0.05 * (org.tokens.length - n));
  }
  // Brand inside a longer legal name: "AgileBits UK Ltd t/a 1Password" (trading name: strong), "Digital Moneybox Limited"
  // (weaker). Distinctive queries only (5+ characters), so "Box" or "Cleo" doesn't match every org containing the word.
  const at = q.key.length >= 5 ? indexOfRun(org.tokens, q.tokens) : -1;
  if (at > 0) {
    const ta = org.tokens.slice(Math.max(0, at - 2), at).join(" ");
    if (/\b(t a|ta|trading as)$/.test(ta) || org.tokens[at - 1] === "as") return 0.85;
    return Math.max(0.6, 0.75 - 0.05 * (org.tokens.length - n - 1));
  }
  const shared = q.tokens.filter((t) => org.tokens.includes(t)).length;
  const jaccard = shared / new Set([...q.tokens, ...org.tokens]).size;
  let common = 0;
  for (const b of q.bigrams) if (org.bigrams.has(b)) common++;
  const dice = (2 * common) / (q.bigrams.size + org.bigrams.size || 1);
  return 0.8 * Math.max(jaccard, dice);
}

/** Index where `run` appears as consecutive tokens in `tokens`, or -1. */
function indexOfRun(tokens: string[], run: string[]): number {
  for (let i = 0; i + run.length <= tokens.length; i++) if (run.every((t, j) => tokens[i + j] === t)) return i;
  return -1;
}

/**
 * Suggested ledger sponsor status from the best score. A suggestion only — the agent judges the candidates.
 *  yes      best >= 0.95: same name after normalisation
 *  unknown  best >= 0.6: plausible candidate (e.g. trading name is a prefix of the registered name); verify
 *  no       nothing plausible. Caveat: a trading name can be unrelated to the registered name (e.g. a parent company).
 */
export const YES_THRESHOLD = 0.95;
export const UNKNOWN_THRESHOLD = 0.6;
const MIN_SCORE = 0.4; // don't list candidates below this

export interface Match {
  score: number;
  name: string;
  town: string;
  county?: string;
  routes: string[];
  rating: string[];
}

export interface FindResult {
  query: string;
  suggested: SponsorStatus;
  match?: string; // best registered name when suggested is yes/unknown
  candidates: Match[];
}

export function findSponsor(query: string, register: Org[], limit = 5): FindResult {
  const tokens = normalise(query);
  if (!tokens.length) return { query, suggested: "no", candidates: [] }; // e.g. "株式会社" or "---": nothing to match on
  const key = tokens.join("");
  const q = { tokens, key, bigrams: bigrams(key) };
  const candidates = register
    .map((org) => ({ org, s: score(q, org) }))
    .filter((x) => x.s >= MIN_SCORE)
    .sort((a, b) => b.s - a.s || a.org.name.length - b.org.name.length)
    .slice(0, limit)
    .map(({ org, s }) => ({
      score: Math.round(s * 100) / 100,
      name: org.name,
      town: org.town,
      ...(org.county ? { county: org.county } : {}),
      routes: org.routes,
      rating: org.ratings,
    }));
  const best = candidates[0]?.score ?? 0;
  const suggested: SponsorStatus = best >= YES_THRESHOLD ? "yes" : best >= UNKNOWN_THRESHOLD ? "unknown" : "no";
  return { query, suggested, ...(suggested !== "no" ? { match: candidates[0].name } : {}), candidates };
}
