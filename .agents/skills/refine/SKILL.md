---
name: refine
description: Gap analysis between what the market asks for (roles seen in the ledger) and what the candidate puts out (CV + profile), producing concrete CV and profile proposals. Use when asked to refine, review the search, run a gap analysis, or improve the CV/profile.
---

# refine

Goal: specific changes that make the candidate's CV and profile match the target roles better — each with the reason it should improve the odds. Recurrent: each run builds on the last report.

## Inputs
- `.local/learned/refine.md` — what earlier runs learned about this candidate (CV source layout, what was proposed, accepted, rejected). Read it first.
- `pnpm ledger list` — roles seen, with status. Weight `applied`/`interviewing`/`offer` and high-fit `suggested` roles most (the roles the candidate is targeting); `skipped` tells you what the candidate doesn't want.
- Posting text for those roles: `pnpm tsx .agents/skills/refine/scripts/postings.ts .local/refine/postings-<date>.json [--min-fit N] [--status ...] [--cv path]` re-fetches every ledger posting (one board request per company, ~1 req/sec/host, reports gone ones), prints a keyword table (postings mentioning / fit-weighted % / in CV?) and the "N years" asks. `--cv` defaults to `.local/cv.json`. Then **read the top ~7 by fit in full** — the counts are literal-word matches and miss phrasing ("shipped to real customers", "permission boundary").
- The CV: if `cvRefreshCommand` is set in `.local/config.json`, run it; then read `.local/cv.json`. If it's missing or still the fictional sample from `.local.example/` ("Ada Example"), stop and tell the user to supply their own (symlink or copy, JSON Resume shape).
- `.local/profile.md` (read-only).
- The latest `.local/refine/*.md` — what was proposed before and whether it was taken.

## Analysis
1. What the target roles ask for: recurring skills, domains, keywords, seniority signals, phrasing. Count across postings; say how many postings back each point.
2. What the CV and profile say about the same things. Gaps: missing, buried, worded differently from how the market words it, or under-evidenced.
3. Outcomes, as a sanity check only: what got human replies vs rejections. Numbers are small — don't build rules on them.

## Output
Write `.local/refine/<YYYY-MM-DD>.md`:
- **Summary**: the 3 changes most likely to help.
- **CV proposals**: "change X → Y, because Z (seen in N of M target postings)". Never invent experience; only reword, reorder, surface or cut what's true. Flag anything that needs the user's input.
- **Profile proposals**: same format, for `.local/profile.md`. Report-only: never edit the profile.
- **Search proposals**: changes to targets/queries for the `search` skill (you may apply these directly: generic ones to `search/SKILL.md`, candidate-specific ones to `.local/learned/search.md` / `.local/targets.txt`).
- **What changed since last report.**

## Making the CV proposals
Edits are proposals: the user reviews them before anything ships.
1. Resolve the CV: `realpath .local/cv.json` (follows the symlink). Find where it comes from:
   - **Generated** — `cvRefreshCommand` is set, or the target's repo (README, package scripts, a generator) shows the file is built from sources: find the real source files in that repo and edit those, never the generated file. Record the source layout in `.local/learned/refine.md` so the next run doesn't rediscover it.
   - **Plain hand-edited JSON** — edit the file directly.
2. Before editing, if the file or sources are in a git repo, `git -C <repo> status --short` must not show changes to the files you're about to edit; if it does, stop and report (never stash, reset or overwrite the user's work). If they are not in a git repo, write `<file>.bak` next to each file first.
3. Make the edits. Then run `cvRefreshCommand` (if set) and the repo's own checks (tests, lint, type-check, as its README/scripts define them) and confirm they still pass and `.local/cv.json` reflects the change.
4. **Never commit, push, publish or deploy** in the CV's repo (e.g. skip any script that renders or uploads the CV). Leave the edits uncommitted and tell the user to review them with `git -C <repo> diff` (or against the `.bak`).

## Get better every run
- Generic method (keyword blind spots, fetch quirks, steps that work): update this file and the scripts; commit with the reason. Tune `KEYWORDS` in `scripts/postings.ts` when a count is misleading.
- About this candidate (what the user accepted vs rejected and why, open gaps, CV source layout): `.local/learned/refine.md`, never committed.

## Learned
Generic only; candidate-specific notes are in `.local/learned/refine.md`.
- Stay on scope: refine is about what the candidate puts out (CV, profile, search targets). Per-posting uncertainty (sponsorship or right-to-work wording, salary, location doubts) belongs on that job: a ledger `notes` update and the `research` brief, not the refine report.
- Keyword-count blind spots: "Testing" doesn't match TDD/Vitest/Playwright; "APIs" doesn't match "REST"; "Security"/"Customers" match boilerplate. Read the sentences before claiming a gap.
- Ledger URLs for Greenhouse custom career sites (e.g. careers pages on the company's own domain) don't carry the board slug; the script takes it from the ledger id minus hyphens (acme-widgets → acmewidgets). Workable descriptions come from `api/v2/accounts/<slug>/jobs/<shortcode>`.
