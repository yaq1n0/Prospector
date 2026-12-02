// Views = a filter plus display options (sort, grouping, visible fields). Pure functions, no React.
import type { Job, Status } from "../../src/types";

export type ViewId = "triage" | "fresh" | "active" | "all" | "skipped" | "rejected" | "ghosted" | "withdrawn";
export type SortKey = "fit" | "posted" | "updated" | "company";
export type GroupKey = "none" | "status" | "week";
export type Field = "reason" | "score" | "location" | "age";
export type Display = { sort: SortKey; group: GroupKey; fields: Field[] };

const DAY = 86_400_000;
export const ACTIVE: Status[] = ["applied", "interviewing", "offer"];
const CLOSED: Status[] = ["skipped", "rejected", "ghosted", "withdrawn"];
/** Workflow order, used for status groups: untriaged, in flight, then closed outcomes. */
export const STATUS_ORDER: Status[] = ["suggested", "applied", "interviewing", "offer", "rejected", "ghosted", "withdrawn", "skipped"];
export const ALL_FIELDS: Field[] = ["reason", "score", "location", "age"];

export type ViewDef = { id: ViewId; label: string; key?: string; match: (j: Job, fresh: (j: Job) => boolean) => boolean; display: Display };
const d = (sort: SortKey, group: GroupKey): Display => ({ sort, group, fields: ALL_FIELDS });
export const VIEWS: ViewDef[] = [
  { id: "triage", label: "Triage", key: "t", match: (j) => j.status === "suggested", display: d("fit", "none") },
  { id: "fresh", label: "Fresh", key: "f", match: (j, fresh) => fresh(j) && !CLOSED.includes(j.status), display: d("posted", "status") },
  { id: "active", label: "Active", key: "a", match: (j) => ACTIVE.includes(j.status), display: d("updated", "status") },
  { id: "all", label: "All jobs", key: "e", match: () => true, display: d("fit", "status") },
  ...CLOSED.map((s): ViewDef => ({ id: s as ViewId, label: s[0].toUpperCase() + s.slice(1), match: (j) => j.status === s, display: d("updated", "none") })),
];
export const viewDef = (id: ViewId) => VIEWS.find((v) => v.id === id) ?? VIEWS[0];

/** Whole days since posting; undefined when unknown. */
export const ageDays = (j: Job, now = Date.now()) => {
  const t = j.posted_at ? Date.parse(j.posted_at) : NaN;
  return Number.isNaN(t) ? undefined : Math.max(0, Math.floor((now - t) / DAY));
};
const updatedAt = (j: Job) => j.history.at(-1)?.at ?? j.found_at;

export function sortJobs(jobs: Job[], sort: SortKey, now = Date.now()): Job[] {
  const by: Record<SortKey, (a: Job, b: Job) => number> = {
    fit: (a, b) => (b.fit?.score ?? -1) - (a.fit?.score ?? -1),
    posted: (a, b) => (ageDays(a, now) ?? 1e9) - (ageDays(b, now) ?? 1e9),
    updated: (a, b) => updatedAt(b).localeCompare(updatedAt(a)),
    company: (a, b) => a.company.localeCompare(b.company),
  };
  return [...jobs].sort((a, b) => by[sort](a, b) || by.fit(a, b) || a.company.localeCompare(b.company));
}

/** Monday (UTC) of the posting week, as YYYY-MM-DD. */
export const weekOf = (iso: string) => {
  const t = new Date(iso.slice(0, 10) + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
};

export type Group = { key: string; label: string; status?: Status; jobs: Job[] };
/** Groups keep the order of `jobs` inside them; empty groups are dropped. */
export function groupJobs(jobs: Job[], group: GroupKey, now = Date.now()): Group[] {
  if (group === "none") return [{ key: "all", label: "", jobs }];
  if (group === "status")
    return STATUS_ORDER.map((s) => ({ key: s, label: s[0].toUpperCase() + s.slice(1), status: s, jobs: jobs.filter((j) => j.status === s) })).filter(
      (g) => g.jobs.length,
    );
  const weeks = new Map<string, Job[]>();
  for (const j of jobs) {
    const k = j.posted_at ? weekOf(j.posted_at) : "none";
    weeks.set(k, [...(weeks.get(k) ?? []), j]);
  }
  const thisWeek = weekOf(new Date(now).toISOString());
  const label = (k: string) => {
    if (k === "none") return "No posting date";
    if (k === thisWeek) return "This week";
    const sameYear = k.slice(0, 4) === thisWeek.slice(0, 4);
    const date = new Date(k + "T00:00:00Z").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: sameYear ? undefined : "numeric",
      timeZone: "UTC",
    });
    return `Week of ${date}`;
  };
  return [...weeks.keys()]
    .sort((a, b) => (a === "none" ? 1 : b === "none" ? -1 : b.localeCompare(a)))
    .map((k) => ({ key: k, label: label(k), jobs: weeks.get(k)! }));
}

/** Every whitespace-separated term must appear somewhere in the haystack. */
export const matches = (hay: string, q: string) => {
  const h = hay.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((t) => h.includes(t));
};
