# Prospector

Agent skills for a job search: **search → research → apply → refine**. The agent finds and researches roles and proposes CV/profile changes; the candidate applies. Generic: everything about the candidate lives in the gitignored `.local/`.

## Setup

```bash
pnpm install
cp -R .local.example .local                    # your private workspace (gitignored)
#   .local/config.json  -> edit: requireSponsorMatch, freshDays, cvRefreshCommand
#   .local/profile.md   -> fill in what isn't on the CV
#   .local/cv.json      -> replace with your CV (JSON Resume), ideally a symlink:
ln -sf /absolute/path/to/your/cv.json .local/cv.json
pnpm sponsors pull        # UK Skilled Worker sponsor register -> .local/sponsors/
pnpm dev                  # web UI over the ledger
```

The CV must be a [JSON Resume](https://jsonresume.org/) file ([schema](https://jsonresume.org/schema)). If yours lives elsewhere (a site repo, a résumé builder export), symlink it so the skills always read the current version.

`cvRefreshCommand` (optional) is a shell command the skills run before reading `.local/cv.json`, for a CV generated from other sources (e.g. `node scripts/build-cv.js`).

Then in Claude Code (or any agent that reads `.agents/skills`):

```text
/search                   # find roles -> ledger (status: suggested)
/research <ledger id>     # brief -> .local/research/<id>.md
/refine                   # gap analysis -> .local/refine/<date>.md + uncommitted edits to the CV's source
```

- `AGENTS.md` — principles and inputs (`CLAUDE.md` symlinks to it).
- `.agents/skills/` — the skills; `.claude/skills` symlinks here. Skills improve themselves: generic knowledge in their `SKILL.md`, candidate-specific learnings in `.local/learned/<skill>.md`.
- `.local.example/` — the three files you supply, as templates (`cv.json` is a fictional sample). `.local/config.json`: `requireSponsorMatch` (only confirmed Skilled Worker sponsors reach the ledger), `freshDays` (posting age that counts as fresh), `cvRefreshCommand`.
- `src/` — `ledger` and `sponsors` CLIs (`pnpm ledger --help`, `pnpm sponsors --help`), with tests (`pnpm test`).
- `ui/` — the web UI (`pnpm dev`): Triage / Fresh / Active views, ⌘K command menu, single-key status changes (`?` lists every shortcut). Design principles in `ui/DESIGN.md`.
- `.local/` — private and gitignored: `config.json`, `cv.json`, `profile.md`, `ledger.jsonl`, `learned/`, target lists (e.g. `targets.txt`), sponsor register copies, research, refine reports.

## Development

Run `pnpm check` before pushing: typecheck, lint ([oxlint](https://oxc.rs/docs/guide/usage/linter) for TypeScript — ESLint's TypeScript plugin doesn't support TypeScript 7 yet — plus markdownlint), `prettier --check`, and tests. `.oxlintrc.json` turns off `exhaustive-deps` and the React Compiler-only rules (`refs`, `purity`, `immutability`, `set-state-in-effect`): the UI doesn't use the compiler, and its memo dependencies are deliberately coarse. `pnpm format` and `pnpm lint:fix` fix most of what it reports. CI (`.github/workflows/ci.yml`) runs `pnpm check` on Node 24 for every push to `main` and every pull request; tests use temp paths, so CI needs no `.local/` and no network.
