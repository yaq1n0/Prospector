# Prospector

Agent skills for one candidate's job search: **search → research → apply → refine**. Agents find and research roles and propose improvements; the user applies and does all outreach. The tool is generic; everything about the candidate lives in the gitignored `.local/`.

## Inputs (read these, never contradict them)
- `.local/config.json` — the candidate's settings (template: `.local.example/config.json`; missing file or keys fall back to defaults in `src/config.ts`):
  - `requireSponsorMatch` (default true): `ledger add` rejects any job whose sponsor isn't a confirmed "yes".
  - `freshDays` (default 14): postings this young are "fresh". Record `posted_at` on every job — applying within ~2 weeks of posting is the strongest predictor of replies.
  - `cvRefreshCommand` (optional): shell command that regenerates the CV, for CVs built from other sources.
- The CV — `.local/cv.json` ([JSON Resume](https://jsonresume.org/schema) shape: `basics`, `work`, `education`, `projects`, `skills`), usually a symlink to wherever the candidate's CV lives. To read it: if `cvRefreshCommand` is set, run it; then read `.local/cv.json`. If it's missing, or still the fictional sample from `.local.example/` (`basics.name` "Ada Example"), stop and tell the user to replace it with their own CV (symlink or copy, JSON Resume shape).
- `.local/profile.md` — what isn't on the CV: situation, right to work, constraints, preferences. Belongs to the user: read it, never edit it.
- `.local/ledger.jsonl` — every job seen this round and what happened to it.
- `.local/learned/<skill>.md` — what each skill learned about this candidate (targets, preferences, what was kept or skipped). Each skill reads its own at the start.

## Tools
- `pnpm ledger ...` — the only way to write the ledger (`add`, `set <id> <status>`, `update`, `get`, `list`, `has`, `stats`). Statuses: `src/types.ts`.
- `pnpm sponsors pull` / `pnpm sponsors find "<name>"` — UK Skilled Worker sponsor register, cached in `.local/sponsors/` with a timestamped filename.
- `pnpm dev` — web UI over the ledger for the user.
- Run `pnpm check` before committing code changes.

## Skills (`.agents/skills/`, symlinked to `.claude/skills/`)
- `search` — find roles that fit, add them to the ledger as `suggested`.
- `research` — one company/role against the candidate's profile and CV → `.local/research/<id>.md`.
- `refine` — gap analysis of what the market asks for vs what the candidate puts out → proposals.

## Principles
1. **Never apply, send or message anything.** Draft only. The user applies.
2. **Private stays local.** Job data, research, profile, CV, config, learnings and proposals live in `.local/`. Never commit them, never put anything about the candidate in tracked files, and never put personal details in requests to outside services (headers, URLs, queries).
3. **CV and profile changes are proposals.** CV: edit the CV's real source and leave the edits **uncommitted** for the user to review (see the `refine` skill). Profile: write the proposal into the refine report; apply only when the user approves.
4. **Skills improve themselves.** Any skill may edit its own `SKILL.md`, add scripts under its folder, or add shared code in `src/`, whenever that makes the next run better or cheaper. Generic tool and source knowledge goes in those tracked files (commit with the reason); anything specific to this candidate goes in `.local/learned/<skill>.md` (or other `.local/` inputs such as `.local/targets.txt`). Changing these principles needs the user.
5. **Sponsorship is a hard gate** when `requireSponsorMatch` is on, and any visa deadline is context, not a ranking factor: don't trade fit for speed of sponsorship.
6. **Respect sources.** Public job-board APIs and pages only, ~1 request/sec per host, no LinkedIn scraping (LinkedIn is manual).
7. **Be honest about evidence.** Small numbers are small; say how sure you are.
