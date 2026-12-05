---
name: research
description: Research one company/role from the ledger against the candidate's profile and CV, and write a one-page brief to .agents/skills/research/.local/briefs/<file>.md (file = id made filename-safe). Use when asked to research a company, a job, or a ledger id.
---

# research

Input: a ledger id (`pnpm ledger get <id>`), or a company/role/URL — if it isn't in the ledger, add it first (`source: manual` unless known).

Goal: everything the user needs to decide whether to apply and how, on one page. Facts with sources; label guesses as guesses.

## Where you write
Everything you write for this candidate goes in `.agents/skills/research/.local/` (gitignored, yours; the repo-root `.local/` is the user's: read it, never write there except through `pnpm ledger`). Nothing goes loose: one-off work (probes, scratch, intermediate files) goes in `.agents/skills/research/.local/runs/<YYYY-MM-DD>/`.

## Steps
1. Read `.agents/skills/research/.local/learned.md` (what earlier runs learned about this candidate), `.local/profile.md` (read-only), the CV (if `cvRefreshCommand` is set in `.local/config.json`, run it; then read `.local/cv.json`; if missing or still the fictional sample from `.local.example/` ("Ada Example"), stop and tell the user to supply their own — symlink or copy, JSON Resume shape), and the full posting. ATS posting pages are JS-rendered; use the board API from `search/SKILL.md` and filter by posting id (Ashby: `descriptionPlain`, `department`, `workplaceType`, `publishedAt`). Note the `department`: a "Software Engineer" in a non-engineering department (internal tooling) is a different job from one in Engineering. While the board is open, grep every posting for sponsor/visa/right-to-work/clearance wording: it shows the company's pattern and whether this role differs from it.
2. Research the company: what it builds, size and stage, funding/health, UK engineering presence, tech stack, recent news, Glassdoor-style signals if available. Re-check the sponsor register (`pnpm sponsors find`) and look for evidence they actually sponsor engineers (posting wording, past roles).
3. Find the human path: hiring manager, engineering leads, in-house recruiters, any connection to the candidate's past employers or projects. Names and public profile links only — never contact anyone. LinkedIn is manual, so: work out which function owns the role (department, who the users are), web-search that function's head at the company (Crunchbase person pages often name CFO/CTO-level owners, but are undated: mark "verify on LinkedIn"), and give the user the exact LinkedIn searches to run. Search queries contain the company and role only, never the candidate's details.
4. Write `.agents/skills/research/.local/briefs/<file>.md`, where `<file>` is the id with every character outside `[A-Za-z0-9._-]` replaced by `_` (ids contain `:`, which Windows forbids, Finder shows as `/`, and scp/rsync read as a host separator). E.g. `ashby:acme:1a2b3c…` → `ashby_acme_1a2b3c….md`. Put the full id on the brief's first lines.
   - **Verdict** (apply / maybe / skip) and why, in two lines.
   - **The role**: what they actually need, in plain words; must-haves vs nice-to-haves.
   - **Fit**: requirement → evidence from the CV, with gaps marked honestly.
   - **What to emphasise**: which CV points to lead with for this role; suggested wording for a short note or form answers (draft only, British English, no exaggeration, never misstate right to work).
   - **Human path**: who, and the suggested route.
   - **Risks**: sponsorship, level, location, anything odd.
   - **Sources**: links.
5. `pnpm ledger update <id> '{"research": ".agents/skills/research/.local/briefs/<file>.md", "fit": {"score": N, "why": "..."}}'`. The `research` path must be relative to the repo root and start with `.agents/skills/research/.local/briefs/`: the UI's `GET /api/research/:id` resolves it from the root and returns 403 for anything else. `update` is a shallow merge, so always send both `score` and `why` (update them if research changed your view).

## Get better every run
Generic method (a reliable source, a faster way to find people, a section the user never uses): update this file or script repeatable lookups under `scripts/`, and commit with the reason. Anything about this candidate (preferences, companies they ruled in or out, open profile questions): `.agents/skills/research/.local/learned.md`, never committed.

## Learnings
- About six web searches are usually enough; Glassdoor ratings and interview notes come through search snippets without fetching. Check ownership news early: an acquisition changes the size/stage picture the ledger had.
- Some companies' engineering postings say the hire "may need to be eligible" for security clearance (SC/DV) while internal roles don't. For a candidate on a visa treat that as a risk to flag, not an automatic skip.
- Salary thresholds: if the posting has no salary, say so and leave the threshold check open; don't quote a figure from memory.
