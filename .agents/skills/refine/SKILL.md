---
name: refine
description: Gap analysis between what the market asks for (roles seen in the ledger) and what the candidate puts out (CV + profile), producing concrete CV and profile proposals. Use when asked to refine, review the search, run a gap analysis, or improve the CV/profile.
---

# refine

Goal: specific changes that make the candidate's CV and profile match the target roles better — each with the reason it should improve the odds. Recurrent: each run builds on the last report.

## Where you write
Everything you write for this candidate goes in `.agents/skills/refine/.local/` (gitignored, yours; the repo-root `.local/` is the user's: read it, never write there except through `pnpm ledger`). Nothing goes loose: one-off work (probes, scratch, intermediate files) goes in `.agents/skills/refine/.local/runs/<YYYY-MM-DD>/`.

## Inputs
- `.agents/skills/refine/.local/learned.md` — what earlier runs learned about this candidate (what was proposed, accepted, rejected, and facts the user confirmed). Read it first.
- `pnpm ledger list` — roles seen, with status. Weight `applied`/`interviewing`/`offer` and high-fit `suggested` roles most (the roles the candidate is targeting); `skipped` tells you what the candidate doesn't want.
- Posting text for those roles: `pnpm tsx .agents/skills/refine/scripts/postings.ts .agents/skills/refine/.local/runs/<date>/postings.json [--min-fit N] [--status ...] [--cv path]` re-fetches every ledger posting (one board request per company, ~1 req/sec/host, reports gone ones), prints a keyword table (postings mentioning / fit-weighted % / in CV?) and the "N years" asks. `--cv` defaults to `.local/cv.json`. Then **read the top ~7 by fit in full** — the counts are literal-word matches and miss phrasing ("shipped to real customers", "permission boundary").
- The CV: if `cvRefreshCommand` is set in `.local/config.json`, run it; then read `.local/cv.json`. If it's missing or still the fictional sample from `.local.example/` ("Ada Example"), stop and tell the user to supply their own (symlink or copy, JSON Resume shape).
- `.local/profile.md` (read-only).
- The latest `.agents/skills/refine/.local/runs/*/report.md` — what was proposed before and whether it was taken.

## Analysis
1. What the target roles ask for: recurring skills, domains, keywords, seniority signals, phrasing. Count across postings; say how many postings back each point.
2. What the CV and profile say about the same things. Gaps: missing, buried, worded differently from how the market words it, or under-evidenced.
3. Outcomes, as a sanity check only: what got human replies vs rejections. Numbers are small — don't build rules on them.

## Output
Write `.agents/skills/refine/.local/runs/<YYYY-MM-DD>/report.md`:
- **Summary**: the 3 changes most likely to help.
- **CV proposals**: "change X → Y, because Z (seen in N of M target postings; cv-eval: ACCEPT, Sonnet +0.xx)". Never invent experience; only reword, reorder, surface or cut what's true. Flag anything that needs the user's input.
- **Profile proposals**: same format, for `.local/profile.md`. Report-only: never edit the profile.
- **Search proposals**: changes to targets/queries for the `search` skill (you may apply these directly: generic ones to `search/SKILL.md`, candidate-specific ones to `.agents/skills/search/.local/learned.md` / `targets.txt`).
- **What changed since last report.**

## Making and measuring CV changes: `pnpm cv-eval`
Prospector only works on `.local/cv.json`; it never edits the CV's real source (AGENTS.md, Principle 3). Every CV change is tested before it's proposed: LLM screeners (the `claude` CLI; Haiku screens, Sonnet decides) compare CV versions head to head on the candidate's own ledger postings. `pnpm cv-eval help` lists the commands; the work dir is `.agents/skills/refine/.local/cv-eval/`.

Goals: (1) the CV does best with the screeners that read it first (ATS/LLM), (2) every element earns its place: removing it loses and every change clearly beats what it replaces, (3) real effects are separated from the method's own biases (controls, held-out jobs), (4) only facts the user has confirmed, (5) cheap and fast, (6) stop when nothing sensible still wins.

The loop:
1. `pnpm cv-eval init`, `pnpm cv-eval jobs`, `pnpm cv-eval controls` (again whenever the base changes). Read any controls warning before going on. Prefer recent postings: `jobs --since <date>` drops older ones, which describe a market that has moved on.
2. `pnpm cv-eval ablate` — what earns its place. Removal "no clear effect" = a cut candidate (or a rewrite candidate).
3. Propose changes from the analysis above and what the user has told you. One change per variant: `pnpm cv-eval new base <name>`, edit one thing in `.agents/skills/refine/.local/cv-eval/variants/<name>.json`, then `pnpm cv-eval compare base <name...>`. Only `ACCEPT` counts.
4. Truth gate: a change that adds a claim needs the user's confirmation (ask; record answers in `.agents/skills/refine/.local/learned.md`). A screener rewarding a claim never makes it true.
5. Before each new round, get a fresh-context advisor (a subagent with only the CV, the accepted changes and their numbers, not your reasoning) to check for overclaims and untested assumptions.
6. Combine the accepted changes into a new variant, confirm it beats the old base (`compare`), and make it the new base.
7. Stop when a round accepts nothing and the advisor finds nothing sensible left untested. Outcome check: `pnpm cv-eval score original <final> --rep 2`. Absolute scores move little even when head-to-head wins are clear; report both, decide only on head-to-head.
8. `pnpm cv-eval apply <final>`. If it wrote `cv.proposed.json`, tell the user to carry the diff to their CV's source. Page limits are the user's: report the word-count change.

Report the loop's results in the refine report: accepted and rejected changes with their numbers, what was cut, confidence, and what wasn't tested (the human skim, always).

Learned (2026-12):
- Head-to-head comparisons reward new relevant, specific information. They don't reward repetition (the repeated-keyword control earns 0), and they only slightly reward generic filler (Sonnet +0.10, Haiku +0.25: the bars).
- Cuts of relevant content lose even when they might help a human skim. Nothing here measures the human skim: say so.
- Haiku agrees with Sonnet on winners (~26/28), not on effect sizes, so it only screens.
- Sonnet absolute scores repeat within ~2 points.
- A right-to-work or location line can outweigh every content change. Test it only when the user asks, as a separate question, and leave the decision to the user.
- Screeners can't use links: a links line always reads "no effect"; keep it for humans.
- For a location question, copy a few jobs into `jobs/` with the location edited (e.g. London to another city or "UK remote") and give them their own group in `jobs/manifest.json`, then `pnpm cv-eval score <variants> --jobs <group>`. That isolates the effect. Hand-made groups survive `jobs` re-runs.

## Get better every run
- Generic method (keyword blind spots, fetch quirks, steps that work): update this file and the scripts; commit with the reason. Tune `KEYWORDS` in `scripts/postings.ts` when a count is misleading.
- About this candidate (what the user accepted vs rejected and why, open gaps, confirmed facts): `.agents/skills/refine/.local/learned.md`, never committed.

## Learned
Generic only; candidate-specific notes are in `.agents/skills/refine/.local/learned.md`.
- Stay on scope: refine is about what the candidate puts out (CV, profile, search targets). Per-posting uncertainty (sponsorship or right-to-work wording, salary, location doubts) belongs on that job: a ledger `notes` update and the `research` brief, not the refine report.
- Keyword-count blind spots: "Testing" doesn't match TDD/Vitest/Playwright; "APIs" doesn't match "REST"; "Security"/"Customers" match boilerplate. Read the sentences before claiming a gap.
- Ledger URLs for Greenhouse custom career sites (e.g. careers pages on the company's own domain) don't carry the board slug; the script takes it from the ledger id minus hyphens (acme-widgets → acmewidgets). Workable descriptions come from `api/v2/accounts/<slug>/jobs/<shortcode>`.
