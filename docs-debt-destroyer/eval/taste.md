# Taste set: docs-debt-destroyer

28 items from Prospector, picked to give a signal: some the judge deletes every time, some it keeps every time, ones where its runs disagreed, ones the reviewer said were wrongly deleted, and its summaries. Each has my suggestion.

**How to fill it in:** leave **You:** empty to accept my suggestion. Otherwise write `keep`, `delete`, or the text you would keep. A short reason helps but is optional.

What happens next: your answers become the ground truth the candidate judges are scored against. If you accept most of my suggestions, we're aligned. Where you don't, that's the correction I take into account.

## 1. `docs/prd-cv-eval.md:55`

```markdown
## Success
- On a fresh run, the loop reproduces this round's main findings without hand-written scripts:
  - Truthful specifics in bullets beat generic ones.
  - Each removal loses.
  - Filler and repeated keywords earn nothing.
- Every applied change has a logged Sonnet result above the bar, and no claim is unconfirmed.
- A full run, from building the job set to the report, takes one session at no more than the budget.
```

Suggest: **keep**

_The judge's summary turned the criteria into stated results._

**You:** I would actually delete this because this is a prd, a design doc that's not meant to persist at all.

## 2. `src/cli-util.ts:27`

```ts
/** Print the message to stderr and exit 2 (1 is reserved for "not found" answers like `has`). */
export function die(msg: string): never {
  console.error(msg);
  process.exit(2);
}

```

Suggest: **keep**

_A cross-CLI exit-code convention you'd otherwise have to infer._

**You:** I would explain what exit 1 and exit 2 does here because it's expensive to rediscover this non-standard convention

## 3. `src/cv-eval/eval.ts:1`

```ts
// CV evaluation: LLM screeners compare CV versions head to head on the candidate's own ledger postings.
// Method (what held up in practice): pairwise in both orders (absolute scores barely move, so they never decide);
// Haiku screens, Sonnet decides (they agree on winners, not on effect sizes); controls set the bar a change must clear
// (an identical copy must tie, a generic filler line measures the "more content" bias, a repeated keyword must earn nothing);
// winners are re-checked on held-out jobs. CV versions are JSON Resume files rendered to markdown (text.ts).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
```

Suggest: **summarize to:**

> CV evaluation: LLM screeners compare CV versions head to head on the candidate's own ledger postings.
> Method (what held up in practice): pairwise in both orders (absolute scores barely move, so they never decide); Haiku screens, Sonnet decides (they agree on winners, not on effect sizes); controls set the bar a change must clear (an identical copy must tie, a generic filler line measures the "more content" bias, a repeated keyword must earn nothing); winners are re-checked on held-out jobs.

_Empirical findings; only the text.ts pointer goes. (The judge dropped the subject line too.)_

**You:**

## 4. `src/cv-eval/eval.ts:127`

```ts
/** Empty dir to run the judge in, so no project CLAUDE.md / AGENTS.md is picked up. */
let judgeCwd: string | undefined;

/**
 * Claude Code CLI as the judge: no tools, no MCP servers, no session, a minimal system prompt, JSON-only reply, run from
 * an empty temp dir. With ANTHROPIC_API_KEY set it also runs --bare (skips user CLAUDE.md, memory, hooks); with OAuth
```

Suggest: **keep**

_Non-obvious why: stops project instructions biasing the judge._

**You:**

## 5. `src/cv-eval/eval.ts:172`

```ts
/** Cache keyed by the exact model + prompt (+ repeat tag), so edited variants or jobs never reuse stale results. */
async function cached(judge: Judge, model: string, prompt: string, rep: string): Promise<Record<string, unknown> | null> {
  const key = createHash("sha256").update(`${model}\n${rep}\n${prompt}`).digest("hex").slice(0, 24);
  const f = p("cache", model, `${key}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  const r = await judge(model, prompt);
```

Suggest: **delete**

_The hash of model + prompt is on the next line; never reusing stale results is the obvious consequence._

**You:**

## 6. `src/cv-eval/eval.ts:229`

```ts
// ---------- decisions ----------

export type Verdict = "accept" | "reject" | "noise";
export interface Decision {
  variant: string;
  verdict: Verdict;
```

Suggest: **delete**

_Section divider._

**You:**

## 7. `src/cv-eval/eval.ts:290`

```ts
  if (kw) repeat.skills.at(-1).keywords.push(kw); // no skills: ctl-repeat stays an identical copy
  saveVariant("ctl-copy", cv);
  saveVariant("ctl-filler", filler);
  saveVariant("ctl-repeat", repeat);
  return ["ctl-copy", "ctl-filler", "ctl-repeat"];
}
```

Suggest: **keep**

_Edge case: a CV with no skills changes what the control measures._

**You:**

## 8. `src/cv-eval/eval.ts:335`

```ts
/** Removes each element in turn. An element earns its place when removing it is a clear loss ("reject"). */
export async function ablate(judge: Judge, base: string, only?: string[]): Promise<AblationRow[]> {
  const cv = loadVariant(base);
  const els = elements(cv).filter((e) => !only || only.some((o) => e.path.startsWith(o)));
  const rows = els.map((e) => {
    const variant = `ab-${base}-${e.path.replace(/[^a-z0-9]+/gi, "-").replace(/-$/, "")}`;
```

Suggest: **summarize to:**

> An element earns its place when removing it is a clear loss ("reject").

_"reject" meaning "keep" is inverted and easy to misread; the first sentence repeats the code._

**You:**

## 9. `src/ledger.test.ts:137`

```ts
    add(job({ ...sponsor("unknown") })); // added while the gate was off
    setConfig({ requireSponsorMatch: true });
    expect(() => add(job({ id: "a", url: "https://x.com/a", ...sponsor("unknown") }))).toThrow(/sponsor not confirmed/);
    expect(() => add(job({ id: "b", url: "https://x.com/b", ...sponsor("no") }))).toThrow(/sponsor not confirmed/);
    expect(() => add(job({ id: "c", url: "https://x.com/c" }))).toThrow(/sponsor not confirmed.*missing/);
    expect(add(job({ id: "d", url: "https://x.com/d", ...sponsor("yes") })).id).toBe("d");
```

Suggest: **keep**

_Explains why this test data exists._

**You:**

## 10. `src/ledger.ts:1`

```ts
// The only code that reads/writes the ledger (.local/ledger.jsonl, one Job per line).
// Used by src/ledger-cli.ts and by the UI's dev-server middleware.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config";
import { STATUSES, type Job, type Status } from "./types";
```

Suggest: **summarize to:**

> The only code that reads/writes the ledger.

_An architectural rule; who imports it is one grep away._

**You:**

## 11. `src/ledger.ts:46`

```ts
/** update() may not touch these; status changes go through update's history logic. */
const IMMUTABLE = new Set(["id", "found_at", "history"]);

/** Comparable form of a URL: no scheme, www, fragment, utm_* params or trailing slash. */
export function normaliseUrl(url: string): string {
  try {
```

Suggest: **delete**

_The `IMMUTABLE` name and `update()` already say this._

**You:**

## 12. `src/ledger.ts:168`

```ts
const LOCK_STALE_MS = 30_000; // a lock older than this is assumed abandoned (crashed writer) and broken
const LOCK_TIMEOUT_MS = 10_000;

/**
 * Run a read-modify-write under an exclusive lock file (`<ledger>.lock`, created with O_EXCL),
 * so concurrent CLI processes and the UI don't lose each other's writes. Synchronous: callers are sync.
```

Suggest: **keep**

_The why behind the timeout (a crashed writer)._

**You:**

## 13. `src/location.ts:127`

```ts
      // Only a city can be foreign-qualified; a UK country name ("UK") never is.
      const foreign = FOREIGN.test(token) || FOREIGN.test(next) || STATE.test(next) || STATE_SUFFIX.test(token);
      const found = foreign ? [] : [...token.matchAll(CITY)].map((m) => m[1]);
      for (const c of found) {
        const name = UK_CITIES.find((u) => u.toLowerCase() === c.toLowerCase())!;
        if (!cities.includes(name)) cities.push(name);
```

Suggest: **delete**

_The next line's FOREIGN/STATE tests show it._

**You:**

## 14. `src/sponsors.ts:145`

```ts
/** Legal-form and filler words that differ between trading and registered names. */
const SUFFIXES = new Set([
  "the",
  "ltd",
  "limited",
  "plc",
```

Suggest: **delete**

_The set's name and contents speak for themselves._

**You:**

## 15. `src/sponsors.ts:172`

```ts
    .replace(/\p{M}/gu, "") // "Nestlé" -> "Nestle"
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
```

Suggest: **delete**

_NFD plus stripping marks is a standard idiom._

**You:**

## 16. `src/sponsors.ts:180`

```ts
  return kept.length ? kept : tokens; // "The Group Ltd" shouldn't normalise to nothing
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
```

Suggest: **keep**

_An edge case plus an example; the fallback looks pointless without it._

**You:**

## 17. `src/sponsors.ts:209`

```ts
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
```

Suggest: **summarize to:**

> A suggestion only: the agent judges the candidates. `unknown` means verify (e.g. trading name is a prefix of the registered name). Caveat: a trading name can be unrelated to the registered name (e.g. a parent company).

_The thresholds are constants just below; what each label asks of the agent isn't._

**You:**

## 18. `src/types.ts:8`

```ts
  "interviewing", // any human stage after applying: screen, interview, final
  "offer",
  "rejected",
  "ghosted", // no reply after ~30 days
  "withdrawn",
] as const;
```

Suggest: **keep**

_Defines what the status means; the code can't._

**You:**

## 19. `src/types.ts:21`

```ts
  checked_at: string; // ISO datetime
}

export interface Fit {
  score?: number; // 0-100, agent judgement
  why: string; // one line
```

Suggest: **keep**

_The type is `string`; ISO datetime (vs `posted_at`'s date-only) can't be seen from the type._

**You:**

## 20. `src/types.ts:36`

```ts
  id: string; // stable: "<source>:<company-slug>:<posting-id>" or a slug of the URL
  company: string;
  role: string;
  url: string;
  location?: string; // only the UK-relevant locations (e.g. "London; UK remote"), not every office
  source: string; // where it was found: greenhouse, ashby, lever, workable, hn, web, referral, manual...
```

Suggest: **keep**

_The id format is a contract; the code only builds it in several places._

**You:**

## 21. `ui/DESIGN.md:7`

```markdown
## Principles
1. **The list is the product.** Sidebar (views) | list | detail. The detail pane shows the selected row;
   nothing opens a page. Structure is felt, not seen: few separators, soft hairlines, no cards, no shadows
   except on floating layers (command menu, toast).
2. **Greyscale first, colour only for meaning.** Neutral greys for text and chrome. Colour is reserved for
   status icons, the "fresh" posting age (green, the strongest reply predictor), sponsor warnings and the
   single accent used for focus/selection. Never decorate with colour.
3. **Dense, single-glance rows.** Row = select box, status icon, fit score, company, role, (fit reason,
   muted, ellipsised), location, posting age. Fixed-width right-aligned meta columns so the eye scans down.
   Show a field only when it carries information (sponsor only when not "yes").
4. **Status iconography over labels.** 14px circular icons that encode progress: dashed circle = suggested
   (untriaged), pie 1/3 = applied, pie 2/3 = interviewing, filled check = offer; closed outcomes are muted
   (slashed circle = skipped, x = rejected/withdrawn, clock = ghosted). Same icon everywhere.
5. **Type scale is small and quiet.** System UI sans, 13px base, 12px meta, 11.5px group headers, 17px detail
   title. Weight (500/600) and grey level create hierarchy, not size. Tabular numerals for scores and ages.
6. **Keyboard-first, mouse-complete.** Every action has a single key and a ⌘K command; every key is
   discoverable in ⌘K (also `?`). Esc always backs out one level (menu, note prompt, selection, search).
7. **Triage is queue-to-zero.** In Triage (suggested, best fit first) each decision removes the row and the
   next one is selected; a toast confirms with Undo (`z`). Bulk: `x` to select, then any status key.
   An empty queue is a calm "done" state, not an error.
8. **Views = filter + display options.** Built-in views (Triage, Fresh, Active, All, closed statuses), each
   remembering its own sort, grouping (status / posting week / none) and visible fields in localStorage.
9. **Motion only answers actions.** 100-150ms fades for menu/toast; no entrance animations; respect
   prefers-reduced-motion.
10. **Light and dark are equals.** Both themes come from the same small set of CSS variables
    (bg, panel, raised, fg, muted, faint, line, hover, sel, accent + status colours). Theme follows the OS,
    overridable from ⌘K.
```

Suggest: **summarize to:**

> 1. **The list is the product.** Sidebar | list | detail; nothing opens a page. No cards; shadows only on floating layers.
> 2. **Greyscale first, colour only for meaning** (status, fresh age, sponsor warnings, focus). Never decorate with colour.
> 3. **Dense, single-glance rows.** Show a field only when it carries information.
> 4. **Status icons over labels.** Same icon everywhere.
> 5. **Hierarchy from weight and grey level, not size.**
> 6. **Keyboard-first, mouse-complete.** Every action has a key and a ⌘K command; Esc backs out one level.
> 7. **Triage is queue-to-zero** with Undo; an empty queue is a calm done state.
> 8. **Motion only answers actions;** respect prefers-reduced-motion.
> 9. **Light and dark are equals.**

_Keep the rules (constraints for future changes). Drop the specifics (px sizes, icon shapes, variable lists, views): the CSS and code have them._

**You:** This is a sensible summarization, but in this case, I would actually just mark this as ignored.

## 22. `ui/api.ts:33`

```ts
/** manual:<company-slug>:<url hash>. The url hash keeps two postings of the same company+role distinct
 *  (url duplicates are still caught by the ledger); "co" stands in when the name has no Latin letters/digits. */
const manualId = (company: string, url: string) =>
  `manual:${slug(company) || "co"}:${createHash("sha256").update(normaliseUrl(url)).digest("hex").slice(0, 8)}`;

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
```

Suggest: **keep**

_Why the URL hash and the "co" fallback exist._

**You:**

## 23. `ui/src/App.tsx:15`

```tsx
/** Single-key status shortcuts; Shift+key asks for a note first. */
const KEYS: Record<string, Status> = { u: "suggested", s: "skipped", a: "applied", i: "interviewing", y: "offer", r: "rejected", h: "ghosted", w: "withdrawn" };
const KEY_OF = Object.fromEntries(Object.entries(KEYS).map(([k, s]) => [s, k])) as Record<Status, string>;
const VERB: Record<Status, string> = {
  suggested: "Moved back to triage",
  skipped: "Skipped",
```

Suggest: **delete**

_The handler shows the Shift behaviour._

**You:**

## 24. `ui/src/App.tsx:39`

```tsx
/** Only the UK-relevant parts of a location (src/location.ts); old ledger rows carry every office. Full value in the tooltip. */
const shortLocation = (loc?: string) => (loc ? relevantLocation([loc]) || loc : "");

const stored = <T,>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "") as T;
```

Suggest: **keep**

_Explains why: old ledger rows carry every office._

**You:**

## 25. `ui/src/App.tsx:89`

```tsx
    window.addEventListener("focus", load); // agents write the ledger in the background
    return () => window.removeEventListener("focus", load);
  }, [load]);
  useEffect(() => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
```

Suggest: **keep**

_Explains why the list reloads on focus._

**You:**

## 26. `ui/src/App.tsx:137`

```tsx
  // Latest PATCH per job; an older response landing later (e.g. notes blur racing a status key) must not overwrite a newer one.
  const patchSeq = useRef(new Map<string, number>());
  const patch = async (id: string, body: { status?: Status; notes?: string; note?: string }) => {
    const n = (patchSeq.current.get(id) ?? 0) + 1;
    patchSeq.current.set(id, n);
    try {
```

Suggest: **keep**

_A race the code guards against, with the scenario that triggers it._

**You:**

## 27. `ui/src/App.tsx:229`

```tsx
        act(reload); // ⇧L; ⇧R is "rejected with a note"
      else if (k === "z" && toast?.undo) act(() => void undo());
      else if (e.key === "Escape")
        act(() => (pending ? setPending(null) : displayOpen ? setDisplayOpen(false) : picked.size ? setPicked(new Set()) : setQuery("")));
      else if (e.key === "g" && !e.shiftKey) act(() => (chord.current = Date.now()));
      else if (KEYS[k] && targets().length) act(() => (e.shiftKey ? setPending(KEYS[k]) : void setStatus(targets(), KEYS[k])));
```

Suggest: **keep**

_Explains why the binding is ⇧L and not the obvious ⇧R._

**You:**

## 28. `ui/src/markdown.ts:16`

```ts
/** Paragraph continuation: any line that doesn't start a new block. Only valid headings count: `#1 priority` is text. */
const PARA_MORE = /^(?!\s*$|#{1,6}\s|>|```|\s*([-*+]|\d+\.)\s)/;

export function parseMarkdown(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.split("\n");
```

Suggest: **summarize to:**

> Only valid headings count: `#1 priority` is text.

_The first sentence repeats the regex; the edge case is the useful part._

**You:**
