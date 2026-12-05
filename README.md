# Prospector

An agentic job searching all-in-one utility. It finds roles that fit you, researches them, and tests your CV against those same postings. You do the applying.

- **CV changes are measured, not guessed.** Most CV advice is convention, and an AI that rewrites your CV tends to prefer its own version. Prospector puts two versions of your CV in front of LLM screeners, the kind employers now use to filter applicants, against the roles you're actually targeting. Controls set the noise level and held-out jobs confirm each win. A change is kept only if it clearly wins.
- **Only roles you can take.** If you need a UK Skilled Worker visa sponsorship, every suggestion is checked against the government sponsor register before you see it.
- **It never acts for you.** It never applies or messages anyone. Your CV, profile and job data stay on your machine: your files in a gitignored `.local/`, and what the agents write in gitignored `.local/` folders inside each skill.

It's built for UK software job seekers who are comfortable in a terminal. Search assumes UK sources and locations.

## Setup

You need Claude Code, Node and pnpm. Refine also calls the `claude` CLI.

```bash
pnpm install
mkdir -p .local && cp -Rn .local.example/. .local/   # fills in missing files, never overwrites yours
```

`pnpm install` may warn about ignored build scripts (esbuild). That's safe to ignore: you don't need `pnpm approve-builds`.

1. **`.local/profile.md`**: what your CV doesn't say, such as right to work, target roles and level, domains, location and deal-breakers. This file has the most effect on the results: every role is judged against it. The skills read it but never change it.
2. **`.local/cv.json`**: your CV in [JSON Resume](https://jsonresume.org/schema) format. If you have a PDF or Word CV, ask your agent to convert it, then check the result. If your CV already lives somewhere else, symlink it here. If it's generated from another source (a site, a template), also set `cvRefreshCommand` in `.local/config.json` to the command that regenerates it: the skills run it before every read. Prospector itself never edits files outside this repo, so CV changes for a symlinked or generated CV go to `.agents/skills/refine/.local/cv.proposed.json` for you to carry across. Your `cvRefreshCommand` is the one exception: it runs wherever you point it.
3. **`.local/config.json`**: set `requireSponsorMatch` to `false` if you don't need sponsorship. Otherwise run `pnpm sponsors pull` now (until you do, `pnpm sponsors status` exits with an error saying no register is downloaded; `/search` pulls it for you if it's missing).

## Use

```text
/search              find roles and add them to the ledger
pnpm dev             triage them in the web UI (? lists shortcuts)
/research <id>       a one-page brief before you apply or interview
/refine              what the market asks for that your CV doesn't show, plus measured CV changes
```

- **Apply quickly.** Applying within about two weeks of a posting going up is the strongest predictor of a reply, so check the Fresh view first.
- **Refine needs search history.** It tests your CV against live postings from your ledger and needs at least 16 that can still be fetched. Run `/search` a few times first. On later rounds, `pnpm cv-eval jobs --since <date>` keeps only recent postings.
- **Refine costs model calls.** Each CV change tested uses about 60 to 70 calls through your `claude` CLI, and a round tests several changes. The cost scales with the number of jobs, so lowering `--eval` and `--holdout` makes it cheaper but noisier.
- **LinkedIn is manual.** Prospector doesn't scrape it.

The skills update their own instructions as they learn: general fixes go into the tracked `SKILL.md` files, and what they learn about you goes into each skill's gitignored `.local/learned.md`. Expect early runs to be slower and noisier than later ones.

## Development

`pnpm check` must pass before you push: it runs the typecheck, lint, format check and tests. CI runs it with no `.local/` and no network access.

Linting uses oxlint because ESLint's TypeScript plugin doesn't support TypeScript 7 yet. The React Compiler rules are off because the UI doesn't use the compiler. `exhaustive-deps` is off because the memo dependencies are deliberately coarse.
