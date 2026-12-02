// Triage surface over the ledger: views sidebar, grouped list, the selected job on the right; keyboard-first, ⌘K for everything.
// Design rules: ui/DESIGN.md.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode, type Ref, type RefObject } from "react";
import { relevantLocation } from "../../src/location";
import { STATUSES, type Job, type Status } from "../../src/types";
import { CommandMenu, type Cmd } from "./Command";
import { parseMarkdown, type Inline } from "./markdown";
import { StatusIcon, ViewIcon, PickaxeIcon } from "./icons";
import { ALL_FIELDS, VIEWS, ageDays, groupJobs, matches, sortJobs, viewDef, type Display, type Field, type GroupKey, type SortKey, type ViewId } from "./views";

type Config = { freshDays: number };
type Theme = "system" | "light" | "dark";
type Toast = { msg: string; undo?: { id: string; prev: Status }[] };

/** Single-key status shortcuts; Shift+key asks for a note first. */
const KEYS: Record<string, Status> = { u: "suggested", s: "skipped", a: "applied", i: "interviewing", y: "offer", r: "rejected", h: "ghosted", w: "withdrawn" };
const KEY_OF = Object.fromEntries(Object.entries(KEYS).map(([k, s]) => [s, k])) as Record<Status, string>;
const VERB: Record<Status, string> = {
  suggested: "Moved back to triage",
  skipped: "Skipped",
  applied: "Applied",
  interviewing: "Interviewing",
  offer: "Offer",
  rejected: "Rejected",
  ghosted: "Ghosted",
  withdrawn: "Withdrawn",
};
const SORTS: Record<SortKey, string> = { fit: "Best fit", posted: "Newest posting", updated: "Recently updated", company: "Company" };
const GROUPS: Record<GroupKey, string> = { none: "No grouping", status: "Status", week: "Posting week" };
const FIELDS: Record<Field, string> = { reason: "Fit reason", score: "Fit score", location: "Location", age: "Posting age" };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return (res.headers.get("Content-Type")?.includes("json") ? res.json() : res.text()) as Promise<T>;
}

/** Only the UK-relevant parts of a location (src/location.ts); old ledger rows carry every office. Full value in the tooltip. */
const shortLocation = (loc?: string) => (loc ? relevantLocation([loc]) || loc : "");

const stored = <T,>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "") as T;
  } catch {
    return fallback;
  }
};
function usePersisted<T>(key: string, fallback: T) {
  const [v, setV] = useState<T>(() => stored(`ledger.${key}`, fallback));
  useEffect(() => localStorage.setItem(`ledger.${key}`, JSON.stringify(v)), [key, v]);
  return [v, setV] as const;
}

export function App() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [config, setConfig] = useState<Config>({ freshDays: 14 });
  const [error, setError] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [viewId, setViewId] = usePersisted<ViewId>("view2", "triage");
  const [displays, setDisplays] = usePersisted<Partial<Record<ViewId, Display>>>("display", {});
  const [freshOnly, setFreshOnly] = usePersisted("fresh", false);
  const [theme, setTheme] = usePersisted<Theme>("theme", "system");
  const [query, setQuery] = useState("");
  const [selId, setSelId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set()); // multi-select (x)
  const [pending, setPending] = useState<Status | null>(null); // status awaiting a note
  const [showAdd, setShowAdd] = useState(false);
  const [menu, setMenu] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const chord = useRef(0); // time "g" was pressed, for g-then-key view jumps

  const view = viewDef(viewId);
  const display = displays[viewId] ?? view.display;
  const setDisplay = (p: Partial<Display>) => setDisplays((ds) => ({ ...ds, [viewId]: { ...display, ...p } }));
  const show = (f: Field) => display.fields.includes(f);

  const load = useCallback(() => api<Job[]>("/api/jobs").then(setJobs, (e) => setError(String(e))), []);
  useEffect(() => {
    void load();
    api<Partial<Config>>("/api/config").then(
      (c) => setConfig((d) => ({ ...d, ...c })),
      () => {},
    );
    window.addEventListener("focus", load); // agents write the ledger in the background
    return () => window.removeEventListener("focus", load);
  }, [load]);
  useEffect(() => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast((x) => (x === toast ? null : x)), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const now = Date.now();
  const isFresh = (j: Job) => (ageDays(j, now) ?? Infinity) <= config.freshDays;
  const all = jobs ?? [];

  const counts = useMemo(
    () => Object.fromEntries(VIEWS.map((v) => [v.id, all.filter((j) => v.match(j, isFresh)).length])) as Record<ViewId, number>,
    [jobs, config.freshDays],
  );

  const groups = useMemo(() => {
    const hay = (j: Job) => [j.company, j.role, j.notes ?? "", j.fit?.why ?? "", j.location ?? ""].join(" ");
    const list = all.filter((j) => view.match(j, isFresh) && (!freshOnly || isFresh(j)) && (!query || matches(hay(j), query)));
    return groupJobs(sortJobs(list, display.sort, now), display.group, now);
  }, [jobs, viewId, display.sort, display.group, freshOnly, query, config.freshDays]);
  const rows = useMemo(() => groups.flatMap((g) => (collapsed.has(g.key) ? [] : g.jobs)), [groups, collapsed]);
  const total = groups.reduce((n, g) => n + g.jobs.length, 0);

  // Keep a selection; when the selected job leaves the view (e.g. just triaged), take the row that moved into its place.
  const lastIndex = useRef(0);
  const selIndex = rows.findIndex((j) => j.id === selId);
  useEffect(() => {
    if (selIndex >= 0) lastIndex.current = selIndex;
    else if (rows.length) setSelId(rows[Math.min(lastIndex.current, rows.length - 1)].id);
  }, [selIndex, rows]);
  const sel = selIndex >= 0 ? rows[selIndex] : undefined;
  useEffect(() => {
    setPending(null);
    listRef.current?.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
  }, [selId]);
  // Drop picks that left the view.
  useEffect(
    () => setPicked((p) => (p.size && [...p].some((id) => !rows.some((j) => j.id === id)) ? new Set([...p].filter((id) => rows.some((j) => j.id === id))) : p)),
    [rows],
  );

  // Latest PATCH per job; an older response landing later (e.g. notes blur racing a status key) must not overwrite a newer one.
  const patchSeq = useRef(new Map<string, number>());
  const patch = async (id: string, body: { status?: Status; notes?: string; note?: string }) => {
    const n = (patchSeq.current.get(id) ?? 0) + 1;
    patchSeq.current.set(id, n);
    try {
      const updated = await api<Job>(`/api/jobs/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
      if (patchSeq.current.get(id) === n) setJobs((js) => js && js.map((j) => (j.id === id ? updated : j)));
      return updated;
    } catch (e) {
      setError(String(e));
    }
  };

  const targets = () => (picked.size ? rows.filter((j) => picked.has(j.id)) : sel ? [sel] : []);
  const setStatus = async (list: Job[], status: Status, note?: string) => {
    setPending(null);
    const todo = list.filter((j) => j.status !== status || note);
    if (!todo.length) return;
    const done = (await Promise.all(todo.map((j) => patch(j.id, { status, note }).then((u) => u && { id: j.id, prev: j.status })))).filter((x) => !!x);
    setPicked(new Set());
    if (done.length)
      setToast({ msg: `${VERB[status]}: ${todo.length === 1 ? todo[0].company : `${done.length} jobs`}${note ? " (with note)" : ""}`, undo: done });
  };
  const undo = async () => {
    const items = toast?.undo;
    if (!items) return;
    setToast(null);
    const results = await Promise.all(items.map((u) => patch(u.id, { status: u.prev, note: "undo" })));
    const failed = results.filter((x) => !x).length;
    setSelId(items[0].id);
    if (failed) setToast({ msg: `Undo failed for ${failed === items.length && items.length === 1 ? "this job" : `${failed} of ${items.length} jobs`}` });
    else setToast({ msg: items.length === 1 ? `Back to ${items[0].prev}` : `Restored ${items.length} jobs` });
  };

  const goView = (id: ViewId) => {
    setViewId(id);
    setPicked(new Set());
    lastIndex.current = 0;
  };
  const move = (d: number, extend = false) => {
    if (!rows.length) return;
    const next = rows[Math.max(0, Math.min(rows.length - 1, (selIndex < 0 ? 0 : selIndex) + d))];
    if (extend && sel) setPicked((p) => new Set([...p, sel.id, next.id]));
    setSelId(next.id);
  };
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const jumpTo = (j: Job) => {
    if (!view.match(j, isFresh) || (freshOnly && !isFresh(j)) || query) {
      setQuery("");
      if (!view.match(j, isFresh)) goView("all");
      if (freshOnly && !isFresh(j)) setFreshOnly(false);
    }
    setCollapsed(new Set());
    setSelId(j.id);
  };
  const reload = () => void load().then(() => setToast({ msg: "Reloaded the ledger" }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") return (e.preventDefault(), setMenu((m) => !m));
      if (menu || e.metaKey || e.ctrlKey || e.altKey) return;
      // Typing fields swallow shortcuts; row checkboxes (.pick) don't, so bulk status keys work after a click.
      if (t.closest("input:not([type=checkbox]), textarea, select")) {
        if (e.key === "Escape") t.blur();
        return;
      }
      const k = e.key.toLowerCase();
      const act = (fn: () => void) => (e.preventDefault(), fn());
      if (Date.now() - chord.current < 1200) {
        chord.current = 0;
        const v = VIEWS.find((x) => x.key === k);
        if (v) return act(() => goView(v.id));
      }
      if (k === "j" || e.key === "ArrowDown") act(() => move(1, e.shiftKey));
      else if (k === "k" || e.key === "ArrowUp") act(() => move(-1, e.shiftKey));
      else if (k === "x" && sel) act(() => toggle(sel.id));
      else if (e.key === "?") act(() => setMenu(true));
      else if (e.key === "/") act(() => searchRef.current?.focus());
      else if (k === "o" && sel) act(() => window.open(sel.url, "_blank", "noreferrer"));
      else if (k === "n" && sel) act(() => notesRef.current?.focus());
      else if (k === "f") act(() => setFreshOnly((f) => !f));
      else if (e.key === "[" || e.key === "]")
        act(() => goView(VIEWS[(VIEWS.findIndex((v) => v.id === viewId) + (e.key === "]" ? 1 : VIEWS.length - 1)) % VIEWS.length].id));
      else if (k === "c") act(() => setShowAdd((v) => !v));
      else if (e.key === "L")
        act(reload); // ⇧L; ⇧R is "rejected with a note"
      else if (k === "z" && toast?.undo) act(() => void undo());
      else if (e.key === "Escape")
        act(() => (pending ? setPending(null) : displayOpen ? setDisplayOpen(false) : picked.size ? setPicked(new Set()) : setQuery("")));
      else if (e.key === "g" && !e.shiftKey) act(() => (chord.current = Date.now()));
      else if (KEYS[k] && targets().length) act(() => (e.shiftKey ? setPending(KEYS[k]) : void setStatus(targets(), KEYS[k])));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const commands = useMemo((): Cmd[] => {
    const tgt = targets();
    const who = tgt.length > 1 ? `${tgt.length} jobs` : tgt[0]?.company;
    const out: Cmd[] = [];
    if (tgt.length) {
      for (const s of STATUSES)
        out.push({
          id: `st-${s}`,
          group: `Set status (${who})`,
          label: cap(s),
          icon: <StatusIcon status={s} />,
          hint: KEY_OF[s],
          run: () => void setStatus(tgt, s),
        });
      for (const s of STATUSES)
        out.push({
          id: `stn-${s}`,
          group: `Set status (${who})`,
          label: `${cap(s)} with a note…`,
          icon: <StatusIcon status={s} />,
          hint: `⇧${KEY_OF[s].toUpperCase()}`,
          run: () => setPending(s),
          searchOnly: true,
        });
    }
    if (sel && tgt.length <= 1) {
      out.push({ id: "open", group: sel.company, label: "Open posting", hint: "o", run: () => window.open(sel.url, "_blank", "noreferrer") });
      out.push({ id: "notes", group: sel.company, label: "Edit notes", hint: "n", run: () => setTimeout(() => notesRef.current?.focus()) });
      out.push({ id: "copy", group: sel.company, label: "Copy posting URL", run: () => void navigator.clipboard?.writeText(sel.url) });
      out.push({ id: "pick", group: sel.company, label: picked.has(sel.id) ? "Deselect" : "Select for bulk change", hint: "x", run: () => toggle(sel.id) });
    }
    for (const v of VIEWS)
      out.push({ id: `v-${v.id}`, group: "Views", label: `Go to ${v.label}`, hint: v.key && `g ${v.key}`, icon: viewIcon(v.id), run: () => goView(v.id) });
    for (const [g, l] of Object.entries(GROUPS))
      out.push({ id: `g-${g}`, group: "Display", label: `Group by: ${l}`, run: () => setDisplay({ group: g as GroupKey }) });
    for (const [s, l] of Object.entries(SORTS))
      out.push({ id: `o-${s}`, group: "Display", label: `Sort by: ${l}`, run: () => setDisplay({ sort: s as SortKey }) });
    for (const f of ALL_FIELDS)
      out.push({
        id: `f-${f}`,
        group: "Display",
        label: `${show(f) ? "Hide" : "Show"} ${FIELDS[f].toLowerCase()}`,
        run: () => setDisplay({ fields: show(f) ? display.fields.filter((x) => x !== f) : [...display.fields, f] }),
        searchOnly: true,
      });
    out.push({
      id: "fresh",
      group: "Display",
      label: freshOnly ? "Show all posting dates" : `Only postings ≤ ${config.freshDays} days old`,
      hint: "f",
      run: () => setFreshOnly((f) => !f),
    });
    out.push({ id: "add", group: "Ledger", label: "Add a job", hint: "c", run: () => setShowAdd(true) });
    out.push({ id: "reload", group: "Ledger", label: "Reload the ledger", hint: "⇧L", run: reload });
    for (const t of ["system", "light", "dark"] as Theme[])
      out.push({ id: `t-${t}`, group: "Ledger", label: `Theme: ${t}`, run: () => setTheme(t), searchOnly: true });
    for (const j of all)
      out.push({
        id: `j-${j.id}`,
        group: "Jobs",
        label: `${j.company} · ${j.role}`,
        icon: <StatusIcon status={j.status} />,
        run: () => jumpTo(j),
        searchOnly: true,
      });
    return out;
  }, [menu]); // rebuilt each time the menu opens

  return (
    <div className="app">
      <aside className="side" aria-label="Views">
        <div className="brand">
          <PickaxeIcon /> Prospector
        </div>
        <button className="search-cmd" onClick={() => setMenu(true)}>
          Search or command <kbd>⌘K</kbd>
        </button>
        <nav>
          {VIEWS.map((v, i) => (
            <div key={v.id}>
              {i === 4 && <div className="side-head">Closed</div>}
              <button className={`nav ${viewId === v.id ? "on" : ""}`} onClick={() => goView(v.id)} title={v.key ? `g ${v.key}` : undefined}>
                {viewIcon(v.id)}
                <span>{v.label}</span>
                <span className="n">{counts[v.id] || ""}</span>
              </button>
            </div>
          ))}
        </nav>
        <p className="side-foot">
          <kbd>?</kbd> all shortcuts
        </p>
      </aside>

      <main className="main">
        <header className="bar">
          <h1>
            {view.label}
            <span className="n">{jobs ? total : ""}</span>
          </h1>
          <div className="tools">
            <button
              className={`chip ${freshOnly ? "on" : ""}`}
              onClick={() => setFreshOnly((f) => !f)}
              title={`Posted within ${config.freshDays} days (f). Undated postings are hidden.`}
            >
              Fresh ≤ {config.freshDays}d
            </button>
            <input
              ref={searchRef}
              type="search"
              placeholder="Filter  /"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
            <div className="pop-wrap">
              <button onClick={() => setDisplayOpen((o) => !o)} aria-expanded={displayOpen}>
                Display
              </button>
              {displayOpen && <DisplayMenu display={display} onChange={setDisplay} onClose={() => setDisplayOpen(false)} />}
            </div>
            <button onClick={() => setShowAdd((v) => !v)} title="c">
              {showAdd ? "Cancel" : "Add job"}
            </button>
          </div>
        </header>
        {error && (
          <div className="error" onClick={() => setError("")}>
            {error} (click to dismiss)
          </div>
        )}
        {showAdd && (
          <AddForm
            onAdded={(j) => {
              setJobs((js) => [...(js ?? []), j]);
              jumpTo(j);
              setShowAdd(false);
            }}
            onError={setError}
          />
        )}

        <div className="split">
          <div className="list" ref={listRef} role="listbox" aria-label="Jobs" aria-multiselectable>
            {!jobs &&
              Array.from({ length: 7 }, (_, i) => (
                <div key={i} className="row skeleton">
                  <span />
                  <span style={{ width: `${30 + ((i * 17) % 40)}%` }} />
                </div>
              ))}
            {groups.map((g) => (
              <section key={g.key}>
                {g.label && (
                  <button
                    className="group"
                    onClick={() =>
                      setCollapsed((c) => {
                        const n = new Set(c);
                        if (!n.delete(g.key)) n.add(g.key);
                        return n;
                      })
                    }
                    aria-expanded={!collapsed.has(g.key)}
                  >
                    <span className="caret">{collapsed.has(g.key) ? "▸" : "▾"}</span>
                    {g.status && <StatusIcon status={g.status} />} {g.label} <span className="n">{g.jobs.length}</span>
                  </button>
                )}
                {!collapsed.has(g.key) &&
                  g.jobs.map((j) => (
                    <Row
                      key={j.id}
                      job={j}
                      selected={j.id === selId}
                      picked={picked.has(j.id)}
                      fresh={isFresh(j)}
                      now={now}
                      show={show}
                      onClick={(e) => (e.metaKey || e.ctrlKey || e.shiftKey ? toggle(j.id) : setSelId(j.id))}
                      onPick={() => toggle(j.id)}
                    />
                  ))}
              </section>
            ))}
            {jobs && !total && <Empty viewId={viewId} query={query} freshOnly={freshOnly} freshDays={config.freshDays} />}
          </div>
          {picked.size ? (
            <Bulk count={picked.size} onStatus={(s) => void setStatus(targets(), s)} onClear={() => setPicked(new Set())} />
          ) : sel ? (
            <Detail
              key={sel.id}
              job={sel}
              fresh={isFresh(sel)}
              now={now}
              pending={pending}
              notesRef={notesRef}
              onStatus={(s, note) => void setStatus([sel], s, note)}
              onAskNote={setPending}
              onNotes={(notes) => void patch(sel.id, { notes })}
            />
          ) : (
            <section className="detail" />
          )}
        </div>
      </main>

      {pending && picked.size > 0 && (
        <div className="scrim" onMouseDown={() => setPending(null)}>
          <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
            <NotePrompt status={pending} onDone={(note) => (note === null ? setPending(null) : void setStatus(targets(), pending, note || undefined))} />
          </div>
        </div>
      )}
      {menu && (
        <CommandMenu
          commands={commands}
          context={picked.size > 1 ? `${picked.size} selected` : sel ? `${sel.company} · ${sel.role}` : undefined}
          onClose={() => setMenu(false)}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast.msg}
          {toast.undo && (
            <button onClick={() => void undo()}>
              Undo <kbd>z</kbd>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const viewIcon = (id: ViewId) =>
  id === "triage" ? (
    <StatusIcon status="suggested" />
  ) : id === "active" ? (
    <StatusIcon status="interviewing" />
  ) : id === "fresh" || id === "all" ? (
    <ViewIcon kind={id} />
  ) : (
    <StatusIcon status={id} />
  );

function Age({ job, fresh, now }: { job: Job; fresh: boolean; now: number }) {
  const d = ageDays(job, now);
  const title = job.posted_at ? `Posted ${job.posted_at.slice(0, 10)}${fresh ? " (fresh)" : ""}` : "Posting date unknown";
  return (
    <span className={`age ${d === undefined ? "unknown" : fresh ? "fresh" : ""}`} title={title}>
      {d === undefined ? "–" : `${d}d`}
    </span>
  );
}

function Sponsor({ job }: { job: Job }) {
  const s = job.sponsor?.status ?? "unknown";
  if (s === "yes") return null;
  return (
    <span className={`flag sp-${s}`} title={job.sponsor?.match ?? "No match on the sponsor register"}>
      sponsor {s}
    </span>
  );
}

function Row(p: {
  job: Job;
  selected: boolean;
  picked: boolean;
  fresh: boolean;
  now: number;
  show: (f: Field) => boolean;
  onClick: (e: MouseEvent) => void;
  onPick: () => void;
}) {
  const j = p.job;
  const score = j.fit?.score;
  return (
    <div className={`row ${p.selected ? "sel" : ""} ${p.picked ? "picked" : ""}`} role="option" aria-selected={p.selected} onClick={p.onClick}>
      <input
        type="checkbox"
        className="pick"
        checked={p.picked}
        tabIndex={-1}
        aria-label={`Select ${j.company}`}
        onClick={(e) => e.stopPropagation()}
        onChange={p.onPick}
      />
      <StatusIcon status={j.status} />
      {p.show("score") && <span className={`score ${score === undefined ? "" : score >= 80 ? "hi" : score < 60 ? "lo" : ""}`}>{score ?? "–"}</span>}
      <div className="title">
        <div className="line">
          <b>{j.company}</b> <span className="role">{j.role}</span> <Sponsor job={j} />
          {j.research && (
            <span className="flag" title="Research brief available">
              brief
            </span>
          )}
        </div>
        {p.show("reason") && j.fit?.why && <div className="why">{j.fit.why}</div>}
      </div>
      {p.show("location") && (
        <span className="loc" title={j.location}>
          {shortLocation(j.location)}
        </span>
      )}
      {p.show("age") && <Age job={j} fresh={p.fresh} now={p.now} />}
    </div>
  );
}

function Empty({ viewId, query, freshOnly, freshDays }: { viewId: ViewId; query: string; freshOnly: boolean; freshDays: number }) {
  const [title, hint]: [string, ReactNode] = query
    ? [
        `No jobs match “${query}”.`,
        <>
          Press <kbd>Esc</kbd> to clear the filter.
        </>,
      ]
    : freshOnly
      ? [
          `Nothing here posted in the last ${freshDays} days.`,
          <>
            Press <kbd>f</kbd> to include older and undated postings.
          </>,
        ]
      : viewId === "triage"
        ? [
            "Triage is clear.",
            <>
              Search agents add suggestions here. <kbd>c</kbd> adds one by hand; <kbd>g</kbd> <kbd>a</kbd> shows what is in flight.
            </>,
          ]
        : viewId === "fresh"
          ? [
              `No open jobs posted in the last ${freshDays} days.`,
              <>
                Run a search to find new postings, or <kbd>g</kbd> <kbd>e</kbd> for all jobs.
              </>,
            ]
          : viewId === "active"
            ? [
                "No applications in flight.",
                <>
                  Apply from Triage (<kbd>g</kbd> <kbd>t</kbd>) with <kbd>a</kbd>.
                </>,
              ]
            : [`No ${viewDef(viewId).label.toLowerCase()} jobs yet.`, null];
  return (
    <div className="empty">
      <p>{title}</p>
      {hint && <p className="muted">{hint}</p>}
    </div>
  );
}

function DisplayMenu({ display, onChange, onClose }: { display: Display; onChange: (p: Partial<Display>) => void; onClose: () => void }) {
  return (
    <>
      <div className="scrim clear" onMouseDown={onClose} />
      <div className="pop" role="dialog" aria-label="Display options">
        <label>
          Grouping
          <select value={display.group} onChange={(e) => onChange({ group: e.target.value as GroupKey })}>
            {Object.entries(GROUPS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ordering
          <select value={display.sort} onChange={(e) => onChange({ sort: e.target.value as SortKey })}>
            {Object.entries(SORTS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <div className="pop-head">Show on rows</div>
        <div className="fields">
          {ALL_FIELDS.map((f) => {
            const on = display.fields.includes(f);
            return (
              <button
                key={f}
                className={`chip ${on ? "on" : ""}`}
                aria-pressed={on}
                onClick={() => onChange({ fields: on ? display.fields.filter((x) => x !== f) : [...display.fields, f] })}
              >
                {FIELDS[f]}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

function StatusButtons({ current, onStatus, onAskNote }: { current?: Status; onStatus: (s: Status) => void; onAskNote?: (s: Status) => void }) {
  return (
    <div className="actions" role="group" aria-label="Set status">
      {STATUSES.map((s) => (
        <button
          key={s}
          className={`st ${current === s ? "on" : ""}`}
          onClick={(e) => (e.shiftKey && onAskNote ? onAskNote(s) : onStatus(s))}
          title={`${KEY_OF[s]}${onAskNote ? ` · Shift-click or ⇧${KEY_OF[s].toUpperCase()} to add a note` : ""}`}
        >
          <StatusIcon status={s} /> {cap(s)} <kbd>{KEY_OF[s]}</kbd>
        </button>
      ))}
    </div>
  );
}

function Bulk({ count, onStatus, onClear }: { count: number; onStatus: (s: Status) => void; onClear: () => void }) {
  return (
    <section className="detail" aria-label="Bulk change">
      <h2 className="detail-title">{count} jobs selected</h2>
      <p className="muted">
        Press a status key to change all of them, <kbd>x</kbd> to toggle the current row, <kbd>Esc</kbd> to clear.
      </p>
      <StatusButtons onStatus={onStatus} />
      <button className="link" onClick={onClear}>
        Clear selection
      </button>
    </section>
  );
}

function Detail(p: {
  job: Job;
  fresh: boolean;
  now: number;
  pending: Status | null;
  notesRef: RefObject<HTMLTextAreaElement | null>;
  onStatus: (s: Status, note?: string) => void;
  onAskNote: (s: Status | null) => void;
  onNotes: (v: string) => void;
}) {
  const j = p.job;
  const [brief, setBrief] = useState<string | null>(null);
  useEffect(() => {
    if (!j.research) return;
    api<string>(`/api/research/${encodeURIComponent(j.id)}`).then(setBrief, (e) => setBrief(`_Could not load the brief: ${String(e)}_`));
  }, [j.id, j.research]);
  const d = ageDays(j, p.now);

  return (
    <section className="detail" aria-label="Selected job">
      <div className="crumb">
        <StatusIcon status={j.status} /> {cap(j.status)}
      </div>
      <h2 className="detail-title">{j.role}</h2>
      <div className="company">
        <b>{j.company}</b>{" "}
        <a href={j.url} target="_blank" rel="noreferrer">
          Open posting <kbd>o</kbd>
        </a>
      </div>

      <div className="fit">
        <span className="score big">{j.fit?.score ?? "–"}</span>
        <p>{j.fit?.why ?? "No fit note from the agent."}</p>
      </div>

      <dl className="props">
        <dt>Posted</dt>
        <dd>
          {d === undefined ? (
            <span className="muted">Unknown</span>
          ) : (
            <>
              <Age job={j} fresh={p.fresh} now={p.now} /> {j.posted_at!.slice(0, 10)}
            </>
          )}
        </dd>
        <dt>Location</dt>
        <dd title={j.location}>{shortLocation(j.location) || <span className="muted">Unknown</span>}</dd>
        {j.salary && (
          <>
            <dt>Salary</dt>
            <dd>{j.salary}</dd>
          </>
        )}
        {j.sponsor?.status !== "yes" && (
          <>
            <dt>Sponsor</dt>
            <dd>
              <Sponsor job={j} />
            </dd>
          </>
        )}
        <dt>Source</dt>
        <dd>
          {j.source}, found {j.found_at.slice(0, 10)}
        </dd>
      </dl>

      <StatusButtons current={j.status} onStatus={p.onStatus} onAskNote={p.onAskNote} />
      {p.pending && <NotePrompt status={p.pending} onDone={(note) => (note === null ? p.onAskNote(null) : p.onStatus(p.pending!, note || undefined))} />}

      <label className="notes">
        <h3>Notes</h3>
        <Notes value={j.notes ?? ""} onSave={p.onNotes} innerRef={p.notesRef} />
      </label>

      {j.research && (
        <article className="brief">
          <h3>Research brief</h3>
          {brief === null ? <p className="muted">Loading the brief…</p> : <Markdown text={brief} />}
        </article>
      )}

      <h3>Activity</h3>
      <ol className="timeline">
        {j.history.map((h, i) => (
          <li key={i}>
            <StatusIcon status={h.status} size={12} /> <span>{cap(h.status)}</span>
            {h.note && <span className="muted"> · {h.note}</span>}
            <time>{h.at.slice(0, 16).replace("T", " ")}</time>
          </li>
        ))}
      </ol>
      <p className="ids">
        {j.id}
        {j.sponsor?.match ? `, sponsor match “${j.sponsor.match}” (${j.sponsor.checked_at.slice(0, 10)})` : ""}
      </p>
    </section>
  );
}

function NotePrompt({ status, onDone }: { status: Status; onDone: (note: string | null) => void }) {
  return (
    <form className="note-prompt" onSubmit={(e) => (e.preventDefault(), onDone(new FormData(e.currentTarget).get("note") as string))}>
      <StatusIcon status={status} />
      <input
        name="note"
        autoFocus
        placeholder={`Note for ${status}, e.g. referral from …`}
        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onDone(null))}
      />
      <button type="submit">Mark {status}</button>
    </form>
  );
}

function Notes({ value, onSave, innerRef }: { value: string; onSave: (v: string) => void; innerRef: Ref<HTMLTextAreaElement> }) {
  const [draft, setDraft] = useState(value);
  // While focused the draft is authoritative: a ledger refresh (status change, window focus) must not clobber typing.
  const base = useRef<string | null>(null); // value when focus began; null when not focused
  const discard = useRef(false); // Esc: drop the draft on the coming blur
  useEffect(() => {
    if (base.current === null) setDraft(value);
  }, [value]);
  return (
    <textarea
      ref={innerRef}
      value={draft}
      rows={Math.max(2, draft.split("\n").length)}
      placeholder="Add a note (n). Saved when you leave the field; ⌘↵ saves too."
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => (base.current = value)}
      onBlur={() => {
        const edited = !discard.current && draft !== base.current;
        base.current = null;
        discard.current = false;
        if (edited) onSave(draft);
        else setDraft(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
        if (e.key === "Escape") {
          // the window handler then blurs
          discard.current = true;
          setDraft(value);
        }
      }}
    />
  );
}

/** Renders the agent-written brief; parsing lives in ./markdown (tested). */
function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      {parseMarkdown(text).map((b, k) => {
        if (b.t === "pre") return <pre key={k}>{b.text}</pre>;
        if (b.t === "h") {
          const H = `h${b.level}` as const;
          return <H key={k}>{renderInline(b.inl)}</H>;
        }
        if (b.t === "list") {
          const L = b.ordered ? "ol" : "ul";
          return (
            <L key={k}>
              {b.items.map((x, n) => (
                <li key={n}>{renderInline(x)}</li>
              ))}
            </L>
          );
        }
        if (b.t === "quote") return <blockquote key={k}>{renderInline(b.inl)}</blockquote>;
        return <p key={k}>{renderInline(b.inl)}</p>;
      })}
    </div>
  );
}

const renderInline = (xs: Inline[]): ReactNode[] =>
  xs.map((x, k) =>
    x.t === "code" ? (
      <code key={k}>{x.v}</code>
    ) : x.t === "strong" ? (
      <strong key={k}>{x.v}</strong>
    ) : x.t === "em" ? (
      <em key={k}>{x.v}</em>
    ) : x.t === "link" ? (
      <a key={k} href={x.href} target="_blank" rel="noreferrer">
        {x.text}
      </a>
    ) : (
      x.v
    ),
  );

function AddForm({ onAdded, onError }: { onAdded: (j: Job) => void; onError: (e: string) => void }) {
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    try {
      onAdded(await api<Job>("/api/jobs", { method: "POST", body: JSON.stringify(body) }));
    } catch (err) {
      onError(String(err));
    }
  };
  return (
    <form className="add" onSubmit={submit}>
      <input name="company" placeholder="Company" required autoFocus />
      <input name="role" placeholder="Role" required />
      <input name="url" type="url" placeholder="Posting URL" required />
      <input name="location" placeholder="Location" />
      <select name="status" defaultValue="applied">
        <option>applied</option>
        <option>suggested</option>
      </select>
      <input name="notes" placeholder="Notes (e.g. referral from …)" />
      <button type="submit">Add job</button>
    </form>
  );
}
