// Shared contract for the ledger. src/ledger.ts is the only code that reads/writes .local/ledger.jsonl;
// the CLI and the UI both go through it.

export const STATUSES = [
  "suggested", // found by search, not yet decided
  "skipped", // decided not to apply
  "applied",
  "interviewing", // any human stage after applying: screen, interview, final
  "offer",
  "rejected",
  "ghosted", // no reply after ~30 days
  "withdrawn",
] as const;
export type Status = (typeof STATUSES)[number];

export type SponsorStatus = "yes" | "unknown" | "no";

export interface Sponsor {
  status: SponsorStatus;
  match?: string; // registered name matched on the gov.uk register
  checked_at: string; // ISO datetime
}

export interface Fit {
  score?: number; // 0-100, agent judgement
  why: string; // one line
}

export interface HistoryEntry {
  status: Status;
  at: string; // ISO datetime
  note?: string;
}

export interface Job {
  id: string; // stable: "<source>:<company-slug>:<posting-id>" or a slug of the URL
  company: string;
  role: string;
  url: string;
  location?: string; // only the UK-relevant locations (e.g. "London; UK remote"), not every office
  source: string; // where it was found: greenhouse, ashby, lever, workable, hn, web, referral, manual...
  found_at: string; // ISO datetime
  posted_at?: string; // ISO date the employer published/last re-posted it (from the ATS); freshness predicts replies
  status: Status;
  sponsor?: Sponsor;
  fit?: Fit;
  salary?: string; // as stated
  research?: string; // path to .agents/skills/research/.local/briefs/<file>.md
  notes?: string;
  history: HistoryEntry[];
}
