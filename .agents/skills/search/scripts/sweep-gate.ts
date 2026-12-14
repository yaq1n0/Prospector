// Merge sweep outputs, drop postings already in the ledger, and run the sponsor gate once per company.
// usage: pnpm tsx .agents/skills/search/scripts/sweep-gate.ts <outDir> <postings.jsonl>... [--overrides companies-overrides.tsv]
//   postings.jsonl: ats-sweep.ts / workable-search.ts output (one ats-scan.ts Posting per line).
//   --overrides: `Company<TAB>yes|no<TAB>registered name or reason` lines, the agent's confirmed verdicts (they win).
// Writes <outDir>/companies.jsonl (one line per company: sponsor verdict, candidates, posting counts) and
// <outDir>/to-judge.jsonl (every posting not yet in the ledger, tagged with its sponsor verdict; register "no" ones too,
// since name matching misses brands whose legal name differs), with NO-SPONSOR? postings set aside in
// <outDir>/no-sponsor.jsonl. Every posting lands in exactly one output: the counts printed at the end must add up,
// which is how nothing drops silently.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normaliseUrl, readAll } from "../../../../src/ledger";
import { findSponsor, loadRegister, newestFile, normalise } from "../../../../src/sponsors";
import type { Job } from "../../../../src/types";
import type { Posting } from "./ats-scan";

/** Company + title key: the whole company name, normalised ("Acme Ltd" = "Acme Limited"; "Global Relay" isn't "Global Payments"). */
export function roleKey(company: string, title: string): string {
  const t = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return `${normalise(company).join(" ")}|${t}`;
}

const source = (url: string) => normaliseUrl(url).split("/")[0];

/**
 * Whether a posting is already in the ledger: same URL or id; or, since the same role can reach us by another source
 * (jobs.workable.com/view vs apply.workable.com), the same company + title from a different source with the same
 * posted_at (or one missing). Company + title alone isn't enough: a new opening often has the same generic title.
 */
export function inLedger(ledger: Pick<Job, "id" | "url" | "company" | "role" | "posted_at">[]): (p: Posting, id: string) => boolean {
  const urls = new Set(ledger.map((j) => normaliseUrl(j.url)));
  const ids = new Set(ledger.map((j) => j.id));
  const roles = new Map<string, { source: string; posted_at?: string }[]>();
  for (const j of ledger) {
    const k = roleKey(j.company, j.role);
    if (!roles.has(k)) roles.set(k, []);
    roles.get(k)!.push({ source: source(j.url), posted_at: j.posted_at });
  }
  return (p, id) =>
    urls.has(normaliseUrl(p.url)) ||
    ids.has(id) ||
    (roles.get(roleKey(p.company, p.title)) ?? []).some((r) => r.source !== source(p.url) && (!r.posted_at || !p.posted_at || r.posted_at === p.posted_at));
}

function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const oi = args.indexOf("--overrides");
  const overridesFile = oi >= 0 ? args.splice(oi, 2)[1] : undefined;
  const [outDir, ...inputs] = args;
  if (!outDir || !inputs.length) {
    console.error("usage: sweep-gate.ts <outDir> <postings.jsonl>... [--overrides file.tsv]");
    process.exit(2);
  }
  const reg = newestFile();
  if (!reg) throw new Error("no sponsor register: run `pnpm sponsors pull`");
  const register = loadRegister(reg.path);
  const overrides = new Map<string, { status: "yes" | "no"; note: string }>();
  if (overridesFile && existsSync(overridesFile))
    for (const l of readFileSync(overridesFile, "utf8").split("\n")) {
      const [c, s, note = ""] = l.split("\t");
      if (c && (s === "yes" || s === "no")) overrides.set(c.trim().toLowerCase(), { status: s, note: note.trim() });
    }

  const seenBefore = inLedger(readAll());

  const byId = new Map<string, Posting>();
  let read = 0;
  for (const f of inputs)
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (!l.trim()) continue;
      read++;
      const p = JSON.parse(l) as Posting;
      byId.set(`${p.ats}:${p.slug}:${p.id}`, p);
    }

  const companies = new Map<string, { name: string; postings: Posting[] }>();
  let dupLedger = 0;
  for (const [id, p] of byId) {
    if (seenBefore(p, id)) {
      dupLedger++;
      continue;
    }
    p.company = p.company.replace(/[\u200b-\u200f\u2060\ufeff]/g, "").trim(); // some boards carry invisible marks
    const k = p.company.toLowerCase();
    if (!companies.has(k)) companies.set(k, { name: p.company.trim(), postings: [] });
    companies.get(k)!.postings.push(p);
  }

  const companyLines: string[] = [],
    judge: string[] = [],
    noSponsor: string[] = [];
  const tally = { yes: 0, unknown: 0, no: 0 };
  let gatedOut = 0;
  for (const [k, c] of companies) {
    const o = overrides.get(k);
    const f = findSponsor(c.name, register, 3);
    const status = o?.status ?? f.suggested;
    tally[status] += c.postings.length;
    companyLines.push(
      JSON.stringify({
        company: c.name,
        sponsor: status,
        by: o ? "override" : "register-match",
        note: o?.note,
        match: f.match,
        candidates: f.candidates.map((x) => `${x.name} (${x.score}, ${x.town})`),
        postings: c.postings.length,
      }),
    );
    // A register "no" from name matching isn't proof (brands differ from legal names: Moneybox is Digital Moneybox
    // Limited), so these postings are judged too, tagged; confirm the legal entity for any that score well.
    if (status === "no") gatedOut += c.postings.length;
    for (const p of c.postings) {
      const line = JSON.stringify({ ...p, sponsor: { status, match: o?.note || f.match } });
      if (p.flags.includes("NO-SPONSOR?")) noSponsor.push(line);
      else judge.push(line);
    }
  }
  writeFileSync(join(outDir, "companies.jsonl"), companyLines.join("\n") + "\n");
  writeFileSync(join(outDir, "to-judge.jsonl"), judge.join("\n") + (judge.length ? "\n" : ""));
  writeFileSync(join(outDir, "no-sponsor.jsonl"), noSponsor.join("\n") + (noSponsor.length ? "\n" : ""));
  const unique = byId.size;
  console.log(
    JSON.stringify(
      {
        lines_read: read,
        unique_postings: unique,
        already_in_ledger: dupLedger,
        companies: companies.size,
        postings_by_sponsor: tally,
        register_no_match_judged_anyway: gatedOut,
        posting_says_no_sponsorship: noSponsor.length,
        to_judge: judge.length,
        adds_up: dupLedger + noSponsor.length + judge.length === unique,
      },
      null,
      1,
    ),
  );
}
if (process.argv[1]?.endsWith("sweep-gate.ts")) main();
