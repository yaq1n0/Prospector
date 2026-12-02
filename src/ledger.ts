// The only code that reads/writes the ledger (.local/ledger.jsonl, one Job per line).
// Used by src/ledger-cli.ts and by the UI's dev-server middleware.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config";
import { STATUSES, type Job, type Status } from "./types";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Read per call so tests (and callers) can point LEDGER_PATH at a temp file. */
export function ledgerPath(): string {
  return process.env.LEDGER_PATH ? resolve(process.env.LEDGER_PATH) : resolve(REPO_ROOT, ".local/ledger.jsonl");
}

export class DuplicateError extends Error {
  constructor(
    message: string,
    public existing: Job,
  ) {
    super(message);
  }
}

/** Fields a caller may supply on add. found_at/status/history are set by add(). */
export type NewJob = Omit<Job, "found_at" | "status" | "history"> & Partial<Pick<Job, "found_at" | "status">>;

const JOB_FIELDS = new Set<string>([
  "id",
  "company",
  "role",
  "url",
  "location",
  "source",
  "found_at",
  "posted_at",
  "status",
  "sponsor",
  "fit",
  "salary",
  "research",
  "notes",
  "history",
]);
const REQUIRED = ["id", "company", "role", "url", "source"] as const;
/** update() may not touch these; status changes go through update's history logic. */
const IMMUTABLE = new Set(["id", "found_at", "history"]);

/** Comparable form of a URL: no scheme, www, fragment, utm_* params or trailing slash. */
export function normaliseUrl(url: string): string {
  try {
    const u = new URL(url.trim());
    // oxlint-disable-next-line unicorn/no-useless-spread -- copy the keys: deleting while iterating the live iterator skips entries
    for (const k of [...u.searchParams.keys()]) if (k.startsWith("utm_")) u.searchParams.delete(k);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    return host + path + (u.searchParams.size ? `?${u.searchParams}` : "");
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, "");
  }
}

export function readAll(): Job[] {
  const path = ledgerPath();
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        return [JSON.parse(line) as Job];
      } catch {
        throw new Error(`${path}:${i + 1}: invalid JSON`);
      }
    });
}

export function get(id: string): Job | undefined {
  return readAll().find((j) => j.id === id);
}

/** Job matching an id or a (normalised) url. */
export function find(idOrUrl: string): Job | undefined {
  const url = normaliseUrl(idOrUrl);
  return readAll().find((j) => j.id === idOrUrl || normaliseUrl(j.url) === url);
}

export function add(input: NewJob): Job {
  return withLock(() => addUnlocked(input));
}

function addUnlocked(input: NewJob): Job {
  const jobs = readAll();
  const now = new Date().toISOString();
  const status = input.status ?? "suggested";
  const job: Job = { ...input, found_at: input.found_at ?? now, status, history: [{ status, at: now }] };
  validate(job);
  const byId = jobs.find((j) => j.id === job.id);
  if (byId) throw new DuplicateError(`duplicate id: ${job.id}`, byId);
  const url = normaliseUrl(job.url);
  const byUrl = jobs.find((j) => normaliseUrl(j.url) === url);
  if (byUrl) throw new DuplicateError(`duplicate url: ${job.url} (already ${byUrl.id})`, byUrl);
  // After the duplicate checks, so an already-seen job reports as a duplicate rather than invalid.
  if (loadConfig().requireSponsorMatch && job.sponsor?.status !== "yes") {
    throw new Error(`sponsor not confirmed (sponsor.status is ${job.sponsor?.status ?? "missing"}; .local/config.json requireSponsorMatch needs "yes")`);
  }
  writeAll([...jobs, job]);
  return job;
}

/**
 * Shallow-merge `patch` into a job. A null value removes an optional field.
 * Changing `status` appends a history entry (with `note` if given).
 */
export function update(id: string, patch: Record<string, unknown>, note?: string): Job {
  return withLock(() => updateUnlocked(id, patch, note));
}

function updateUnlocked(id: string, patch: Record<string, unknown>, note?: string): Job {
  const jobs = readAll();
  const i = jobs.findIndex((j) => j.id === id);
  if (i < 0) throw new Error(`no job with id: ${id}`);
  for (const k of Object.keys(patch)) {
    if (!JOB_FIELDS.has(k)) throw new Error(`unknown field: ${k}`);
    if (IMMUTABLE.has(k)) throw new Error(`field cannot be updated: ${k}`);
  }
  const old = jobs[i];
  const job = { ...old, ...patch } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) if (v === null) delete job[k];
  const next = job as unknown as Job;
  if (patch.status !== undefined && (patch.status !== old.status || note)) {
    next.history = [...old.history, { status: next.status, at: new Date().toISOString(), ...(note ? { note } : {}) }];
  }
  validate(next);
  jobs[i] = next;
  writeAll(jobs);
  return next;
}

export function validate(job: Job): void {
  const j = job as unknown as Record<string, unknown>;
  for (const k of Object.keys(j)) if (!JOB_FIELDS.has(k)) throw new Error(`unknown field: ${k}`);
  for (const k of REQUIRED) {
    if (typeof j[k] !== "string" || !(j[k] as string).trim()) throw new Error(`missing required field: ${k}`);
  }
  if (!isStatus(job.status)) throw new Error(`invalid status: ${job.status} (expected one of ${STATUSES.join(", ")})`);
  if (job.sponsor !== undefined) {
    if (!["yes", "unknown", "no"].includes(job.sponsor?.status)) throw new Error(`invalid sponsor.status: ${job.sponsor?.status}`);
    if (typeof job.sponsor.checked_at !== "string") throw new Error("sponsor.checked_at is required");
  }
  if (job.posted_at !== undefined && !isIsoDate(job.posted_at)) {
    throw new Error(`invalid posted_at: ${job.posted_at} (expected YYYY-MM-DD)`);
  }
  if (job.fit !== undefined && typeof job.fit?.why !== "string") throw new Error("fit.why is required");
}

/** A real calendar date as YYYY-MM-DD (rejects 2026-02-30). */
function isIsoDate(v: unknown): boolean {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
}

export function isStatus(s: unknown): s is Status {
  return (STATUSES as readonly unknown[]).includes(s);
}

const LOCK_STALE_MS = 30_000; // a lock older than this is assumed abandoned (crashed writer) and broken
const LOCK_TIMEOUT_MS = 10_000;

/**
 * Run a read-modify-write under an exclusive lock file (`<ledger>.lock`, created with O_EXCL),
 * so concurrent CLI processes and the UI don't lose each other's writes. Synchronous: callers are sync.
 */
function withLock<T>(fn: () => T): T {
  const lock = `${ledgerPath()}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        continue; // lock vanished between open and stat/unlink: retry now
      }
      if (Date.now() > deadline) throw new Error(`ledger is locked (${lock}); remove it if no other writer is running`);
      sleepSync(Math.min(5 * 2 ** attempt, 100) + Math.random() * 10);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // already gone (e.g. broken as stale); nothing to release
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Write to a temp file then rename, so a crash never leaves a half-written ledger. */
function writeAll(jobs: Job[]): void {
  const path = ledgerPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, jobs.map((j) => JSON.stringify(j) + "\n").join(""));
  renameSync(tmp, path);
}
