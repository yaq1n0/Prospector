---
name: search
description: Find UK software roles that fit the candidate (profile + CV), gate them on Skilled Worker sponsorship when the candidate needs it, and add them to the ledger as suggested. Use when asked to search, find jobs, or look for new roles.
---

# search

Goal: roles worth the candidate's time, added to the ledger with honest reasons and calibrated scores. Score honestly and let the candidate's bar decide what's added: their minimum fit is in `.agents/skills/search/.local/learned.md` (until the user sets one, add anything 55 or above and say how many fall in each band). Never pad with roles that fail a gate.

## Where you write
Everything you write for this candidate goes in `.agents/skills/search/.local/` (gitignored, yours; the repo-root `.local/` is the user's: read it, never write there except through `pnpm ledger`). Nothing goes loose: one-off work (probes, scratch, intermediate files) goes in `.agents/skills/search/.local/runs/<YYYY-MM-DD>/`.

## Before you start
1. Read `AGENTS.md`, `.local/profile.md`, the CV (if `cvRefreshCommand` is set in `.local/config.json`, run it; then read `.local/cv.json`; if missing or still the fictional sample from `.local.example/` ("Ada Example"), stop and tell the user to supply their own — symlink or copy, JSON Resume shape), and `.local/config.json`:
   - `requireSponsorMatch` — when true, only register-confirmed sponsors (`sponsor.status: "yes"`) may be added; `pnpm ledger add` rejects anything else.
   - `freshDays` — a posting at most this many days old is fresh.
2. `pnpm sponsors status` — if it exits non-zero (no register downloaded yet) or the register is older than 7 days, `pnpm sponsors pull`.
3. `pnpm ledger stats` and `pnpm ledger list --fields id,company,role,status` — know what's already seen so you don't resurface it. Look at what the user applied to or skipped: that is the strongest signal of what the candidate wants.
4. Read **Learned** below (generic) and `.agents/skills/search/.local/learned.md` (this candidate: target list, title filter, past runs). Target companies live in `.agents/skills/search/.local/targets.txt` (`Company|ats:slug` per line); if it doesn't exist yet, build it from the profile's target domains: list UK companies in those domains; if the candidate needs sponsorship, gate the names on the register first (`pnpm sponsors find --stdin`, confirming unclear legal names as in **Gate**), which saves probing boards you'd drop anyway; then find the survivors' boards and save it.

## Search
Work from the market, not from a list of companies you thought of: a list only finds what you already know, and employers that hire engineers sit in every industry. Sources, in rough order of value (update this as you learn):
- **Market sweep (every run)** — reads every public board on the supported ATSs, whoever the employer is:
  1. `pnpm tsx .agents/skills/search/scripts/ats-discover.ts <run>/discovered.txt --crawls 3` lists every Greenhouse, Ashby, Lever and Workable board seen in recent Common Crawl captures; `--feeds` does the same for Teamtailor, Pinpoint, BambooHR, Personio and Workday (written to another file). The index answers 502/504 often and slowly: it retries, logs `GAVE UP` for pages it couldn't read, and saves after every host. A board no crawl captured isn't found, so always add `targets.txt` to the sweep too.
  2. `pnpm tsx .agents/skills/search/scripts/workable-search.ts <run>/workable.jsonl --since <date> --exclude "<title filter>"` searches all of Workable's public job search at once (writes as it goes; a query that keeps failing is reported as a `GAPS` line: rerun later) (apply.workable.com's v3 board API rate-limits for 8–24 hours after a few hundred boards). The search also re-lists other boards' postings (`externalDomain`, e.g. a diversity job board re-posting Man Group, BlackRock, Nomura): those carry the re-listing date, so the script flags them `SYNDICATED:<site>`; find the employer's own posting for the real date and URL before adding. A query told to wait hours (Retry-After) is given up and reported as a gap rather than stalling the run. Not every Workable employer is listed there (Polaron wasn't), so Workable boards in `targets.txt` still go through the sweep.
  3. `pnpm tsx .agents/skills/search/scripts/ats-sweep.ts <run>/out <boards.txt>... --since <date> --exclude "<title filter>"` reads every board (one worker per ATS, ~1 req/sec per host, shared per provider for per-company subdomains such as `*.bamboohr.com`; resumable: rerun to retry `unavailable` and `error` boards; a host that blocks (403, a bot check page or a `cf-mitigated: challenge` header) or sends a Retry-After of hours is recorded `unavailable` at once rather than waited on). Leave Workable lines out of discovered boards (step 2 covers them). Output: `boards.jsonl` (every board's hit/miss/unavailable/error, with counts) and `postings.jsonl`.
  4. `pnpm tsx .agents/skills/search/scripts/sweep-gate.ts <run>/gate <postings.jsonl>...` drops postings already in the ledger, runs the register match once per company (`companies.jsonl`) and writes `to-judge.jsonl`. Register "no" postings are judged too: a name match misses brands whose legal name differs, so confirm the legal entity for any that score well. Its printed counts must add up (`adds_up: true`).
  5. Judge `to-judge.jsonl` in batches across helpers against a written rubric (profile, CV, gates, score bands, age penalty), then confirm sponsors for the 55+ ones and add them.
- **Company boards by name** — `targets.txt` (`Company|ats:slug`) for companies that fit, including boards the index misses:
  - Greenhouse `https://boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true` (sweeps list without `content` and fetch `/jobs/<id>` only for postings that pass the title and date filter)
  - Lever `https://api.lever.co/v0/postings/<slug>?mode=json` (EU: `api.eu.lever.co`)
  - Ashby `https://api.ashbyhq.com/posting-api/job-board/<slug>?includeCompensation=true`
  - Workable: v1 widget `https://apply.workable.com/api/v1/widget/accounts/<slug>?details=true` first (has descriptions; rate-limits far less), but it returns `[]` for some live boards, so the scanner then falls back to `POST https://apply.workable.com/api/v3/accounts/<slug>/jobs` with body `{}`. The scanner tracks v3 refusals apart from the widget: when v3 sends a Retry-After of hours, widget boards keep being read and only empty-widget boards are recorded `unavailable` (rerun them after the Retry-After).
  - Feed ATSs (`scripts/feeds.ts`, never probed: give `ats:slug`): `teamtailor:<sub>` or `teamtailor:<custom careers host>` (`/jobs.rss`), `pinpoint:<sub>` (`/postings.json`, no posting dates), `bamboohr:<sub>` (`/careers/list`), `personio:<sub>` (`/xml`), `workday:<tenant>.<wdN>/<site>` (cxs search API; the scanner waits 4 s between its calls). Workday's 429s are mostly not rate limits: they carry `cf-mitigated: challenge`, Cloudflare's bot check, which it serves to Node's fetch but not to curl from the same machine. The scanner reads that header as a block, so after 3 challenged boards in a row the rest of the Workday queue is recorded `unavailable` without further requests. Until that is settled, Workday boards are effectively unreadable: list fitting Workday employers in `unreachable.md`.
  - Breezy `https://<slug>.breezy.hr/json` (unverified: returned non-JSON for one company; the scanner doesn't read it).
  - **Use `scripts/ats-scan.ts`** — probes Greenhouse, Ashby, Lever (incl. EU) and Workable per company, filters UK + engineering titles, flags sponsorship text, and gives each posting `posted_at` and a reduced `location`. Company list and title filter are inputs: `pnpm tsx .agents/skills/search/scripts/ats-scan.ts .agents/skills/search/.local/targets.txt .agents/skills/search/.local/runs/<date>/scan.json [--exclude '<title regex>']` (see its header). Without `--exclude` it drops only non-engineering titles; on a first run build a title filter from the profile's level and role exclusions and record it in `.agents/skills/search/.local/learned.md`. A title filter can hide good roles silently, so check it against `--all` output once: `staff` also drops "Member of Technical Staff", `test` drops "Penetration Tester", `management` drops "Identity and Access Management".
  - Report lines: `HIT` (board found; a `probed` hit may be another company with the same slug, so check the board's company), `MISS` (no board at that slug), `BAD-ATS` (the line names an ATS the scanner doesn't read, e.g. a typo: fix the line), `UNAVAILABLE` (the host kept rate-limiting or failing, or blocked us with a 403 or bot check: the board may exist, so rerun those lines later). Run one scan at a time per ATS host: parallel scans hitting the same host get rate-limited for many minutes. Split the reading and judging across helpers, not the fetching.
- **Boards the scanner can't read** (other ATSs, own career sites, email-only): don't drop a company that fits just because its board is unreadable. List each in `.agents/skills/search/.local/unreachable.md` as `- [Company](careers page URL): why it fits; how jobs are posted`, so the user can open them by hand. Keep the file current: drop companies that close or that you can read later.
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
- **Slug quirks**: a company's board slug or board title can differ from its brand (old names, product names); some boards exist but are empty; a few ATSs return non-JSON. Big employers' boards dominate counts, but don't cap roles per company: add every role that clears the bar and let the user choose between a company's roles.
- **Sponsor register gotchas**: registered legal names often differ from brands (holding companies, "UK Ltd" subsidiaries, "t/a" trading names, renamed companies). Prefix matches around 0.85 are usually the same company. Confirm via the legal entity named on the company's terms/privacy page or Companies House; `grep -i '^name' .agents/.local/sponsors/*.csv` is a quick check.
- **Posting gates**: explicit no-sponsorship and "right to work required" wording is common, especially in HN posts. Some companies' government/defence units require security clearance.
- **False-positive patterns**: export-licence boilerplate ("without sponsorship for an export license") trips naive regexes (handled in the scanner); some postings carry a shouty "unable to provide visas" clause about other circumstances while the company does sponsor; "long-term working rights" is ambiguous. Always read the sponsorship sentence. Greenhouse location is often just "Hybrid" — real cities are in `offices` (the scanner handles it).
- **Web search**: mostly agency/aggregator listings with no named client — useful only to discover company names, then go to their ATS.
- **Posting dates** (verified against live APIs): Greenhouse `first_published` (`updated_at` moves on edits, so a year-old posting can look fresh). Ashby `publishedAt`. Lever `createdAt` (ms epoch). Workable v3 `published`.
- **Ashby `isRemote`** is true on many Hybrid postings — trust `workplaceType`.
- **Probe false hits**: in probe mode (`Company|slug`), Workable's v3 API answers `results: []` for accounts that don't exist, so an unknown slug shows as `HIT ... workable:<slug> total=0`. Treat `total=0` Workable hits as misses.
- **Re-fetchable URLs**: `pnpm cv-eval` re-reads postings via `refine/scripts/postings.ts`, which supports only Greenhouse, Ashby, Lever (incl. EU) and Workable URLs. HN comments and company career pages can't be re-fetched: use them to discover companies, then add the ATS posting URL.
- **YC Work at a Startup**: the public jobs pages are readable without login (data in the page's `data-page` JSON), but its visa field covers US visas only. **cord** needs a login: skip it.
- **Companies House** pages are fetchable without an API key: use them to confirm a brand's legal entity (directors, incorporation date) before trusting a register match.
- **HN vs ATS**: a company's own HN "Who is hiring" post can contradict its ATS boilerplate on sponsorship; quote both in `fit.why`.
- **Slugs**: Ashby slugs can contain dots (`checkout.com`); Greenhouse EU boards answer on the normal API host. Probe mode can hit a same-named company's board (another "Cleo" or "Watershed"): check before trusting a probed hit.
- **Duplicates**: some big boards list one role once per country; the scanner merges same title + same description.
- **Register routes**: `pnpm sponsors` keeps only Skilled Worker licences, so an organisation licensed only for other routes (e.g. UK Expansion Worker) won't match. A fuzzy match can then land on an unrelated organisation: confirm the entity.
- **Sponsor-focused aggregators** (job sites keyed to the register) are dominated by NHS, consultancies and banks on unsupported ATSs; low yield for product-company roles.
