---
name: search
description: Find UK software roles that fit the candidate (profile + CV), gate them on Skilled Worker sponsorship when the candidate needs it, and add them to the ledger as suggested. Use when asked to search, find jobs, or look for new roles.
---

# search

Goal: a short list of roles worth the candidate's time, added to the ledger with honest reasons. Quality over count: a dozen good suggestions beats a hundred weak ones.

## Where you write
Everything you write for this candidate goes in `.agents/skills/search/.local/` (gitignored, yours; the repo-root `.local/` is the user's: read it, never write there except through `pnpm ledger`). Nothing goes loose: one-off work (probes, scratch, intermediate files) goes in `.agents/skills/search/.local/runs/<YYYY-MM-DD>/`.

## Before you start
1. Read `AGENTS.md`, `.local/profile.md`, the CV (if `cvRefreshCommand` is set in `.local/config.json`, run it; then read `.local/cv.json`; if missing or still the fictional sample from `.local.example/` ("Ada Example"), stop and tell the user to supply their own — symlink or copy, JSON Resume shape), and `.local/config.json`:
   - `requireSponsorMatch` — when true, only register-confirmed sponsors (`sponsor.status: "yes"`) may be added; `pnpm ledger add` rejects anything else.
   - `freshDays` — a posting at most this many days old is fresh.
2. `pnpm sponsors status` — if missing or older than 7 days, `pnpm sponsors pull`.
3. `pnpm ledger stats` and `pnpm ledger list --fields id,company,role,status` — know what's already seen so you don't resurface it. Look at what the user applied to or skipped: that is the strongest signal of what the candidate wants.
4. Read **Learned** below (generic) and `.agents/skills/search/.local/learned.md` (this candidate: target list, title filter, past runs). Target companies live in `.agents/skills/search/.local/targets.txt` (`Company|ats:slug` per line); if it doesn't exist yet, build it from the profile's target domains (find UK companies in those domains, then their boards) and save it.

## Search
Work from the profile's target domains and constraints. Sources, in rough order of value (update this as you learn):
- **Company careers boards via public ATS APIs** for companies that fit (no auth needed):
  - Greenhouse `https://boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true`
  - Lever `https://api.lever.co/v0/postings/<slug>?mode=json` (EU: `api.eu.lever.co`)
  - Ashby `https://api.ashbyhq.com/posting-api/job-board/<slug>?includeCompensation=true`
  - Workable `POST https://apply.workable.com/api/v3/accounts/<slug>/jobs` with body `{}` (the v1 widget API returns empty/missing `jobs` for live boards — don't use it). No descriptions in the list: open the posting.
  - Breezy `https://<slug>.breezy.hr/json` (unverified: returned non-JSON for one company).
  - **Use `scripts/ats-scan.ts`** — probes all of the above per company, filters UK + engineering titles, flags sponsorship text, and gives each posting `posted_at` and a reduced `location`. Company list and title filter are inputs: `pnpm tsx .agents/skills/search/scripts/ats-scan.ts .agents/skills/search/.local/targets.txt .agents/skills/search/.local/runs/<date>/scan.json [--exclude '<title regex>']` (see its header). Without `--exclude` it drops only non-engineering titles; on a first run build a title filter from the profile's level and role exclusions and record it in `.agents/skills/search/.local/learned.md`.
- **Web search** for roles and for companies in the target domains hiring in the UK.
- **HN "Ask HN: Who is hiring?"** — latest monthly thread via `https://hn.algolia.com/api/v1/`. `posted_at` = the comment's `created_at` date.
- Other boards that list UK roles with visible sponsorship (e.g. cord, YC Work at a Startup) where readable without login.

## Gate (hard — drop and don't add)
- Sponsorship gates (this bullet and the next) apply only if the profile says the candidate needs sponsorship; otherwise skip them and record `sponsor.status` only if you checked.
- Employer not on the sponsor register: `pnpm sponsors find "<company>"` (or `--stdin` for many). Score clearly a match → `yes`; nothing → drop. Plausible but unsure (trading name vs registered name): confirm it publicly (the company's terms/privacy page or site footer names its legal entity; Companies House shows the number and directors) → `yes`. If you can't confirm: with `requireSponsorMatch` true, drop it (note the company in `.agents/skills/search/.local/learned.md` so the next run can check); with it false, add as `unknown` and say so in `fit.why`.
- Posting says no sponsorship / requires existing right to work.
- Outside the profile's location, level or exclusions.

## Rank: freshness matters
Applying within ~2 weeks of posting is the single strongest predictor of getting a reply. Prefer fresh postings (`posted_at` ≤ `freshDays` ago) and rank them first. A stale posting needs a notably better fit to be worth suggesting at all; when you do suggest one, say its age in `fit.why` (e.g. "posted 2025-03-14, ~6 months old"). Evergreen postings (Greenhouse `first_published` a year+ back) are usually pipelines, not open headcount — treat them as stale.

## Add
For each survivor: `pnpm ledger has <url>` then `pnpm ledger add '<json>'` (array for bulk) with `id` (stable: `<source>:<company-slug>:<posting-id>`), `company, role, url, location, posted_at, source, sponsor {status, match, checked_at}, fit {score, why}, salary` (shape: `src/types.ts`).
- `posted_at`: always, as `YYYY-MM-DD` (from `ats-scan.ts`, the HN comment date, or the posting page). If it truly can't be found, omit it and say "posting date unknown" in `fit.why`.
- `location`: only what's relevant to the profile — UK cities, UK remote, hybrid/on-site — kept short (`London (hybrid)`, `UK remote`, `Cardiff, London; UK remote`). Never list other countries' offices. `ats-scan.ts` already does this (`src/location.ts`).
- `fit.why` is one line a human can act on: why it fits and the main risk (age, if stale). Score 0–100 against the profile and CV; be calibrated, not generous.

Finish with a short summary to the user: how many seen, gated out (by reason), added; the top 3–5 with one line each; anything worth researching next.

## Get better every run
After each run, record what you learned where it belongs:
- **This file → Learned** (commit it): generic source knowledge — API quirks, slug spellings that differ from the company name, register legal-name gotchas, posting-text gates, false-positive patterns, queries/sources that work.
- **`.agents/skills/search/.local/learned.md`** (never commit): anything about this candidate — which suggestions the user kept vs skipped, target companies tried/missing, level gates against this profile, volumes, next-run ideas. New working boards go in `.agents/skills/search/.local/targets.txt`.
- When you do the same mechanical step twice (polling a board list, parsing a feed, batch sponsor checks), write a script under `scripts/` here (TypeScript, run with `pnpm tsx`) and call it next time. Keep scripts small; delete ones that stop earning their place.

## Learned
Generic source knowledge only; candidate-specific notes are in `.agents/skills/search/.local/learned.md`.
- **Slug quirks**: a company's board slug or board title can differ from its brand (old names, product names); some boards exist but are empty; a few ATSs return non-JSON. Big employers' boards dominate counts — cap per-company suggestions at ~2.
- **Sponsor register gotchas**: registered legal names often differ from brands (holding companies, "UK Ltd" subsidiaries, "t/a" trading names, renamed companies). Prefix matches around 0.85 are usually the same company. Confirm via the legal entity named on the company's terms/privacy page or Companies House; `grep -i '^name' .agents/.local/sponsors/*.csv` is a quick check.
- **Posting gates**: explicit no-sponsorship and "right to work required" wording is common, especially in HN posts. Some companies' government/defence units require security clearance.
- **False-positive patterns**: export-licence boilerplate ("without sponsorship for an export license") trips naive regexes (handled in the scanner); some postings carry a shouty "unable to provide visas" clause about other circumstances while the company does sponsor; "long-term working rights" is ambiguous. Always read the sponsorship sentence. Greenhouse location is often just "Hybrid" — real cities are in `offices` (the scanner handles it).
- **Web search**: mostly agency/aggregator listings with no named client — useful only to discover company names, then go to their ATS.
- **Posting dates** (verified against live APIs): Greenhouse `first_published` (`updated_at` moves on edits, so a year-old posting can look fresh). Ashby `publishedAt`. Lever `createdAt` (ms epoch). Workable v3 `published`.
- **Ashby `isRemote`** is true on many Hybrid postings — trust `workplaceType`.
- **Probe false hits**: in probe mode (`Company|slug`), Workable's v3 API answers `results: []` for accounts that don't exist, so an unknown slug shows as `HIT ... workable:<slug> total=0`. Treat `total=0` Workable hits as misses.
- **Re-fetchable URLs**: `pnpm cv-eval` re-reads postings via `refine/scripts/postings.ts`, which supports only Greenhouse, Ashby, Lever (incl. EU) and Workable URLs. HN comments and company career pages can't be re-fetched: use them to discover companies, then add the ATS posting URL.
- **Sponsor-focused aggregators** (job sites keyed to the register) are dominated by NHS, consultancies and banks on unsupported ATSs; low yield for product-company roles.
