# TODO

ddd works end to end but its output isn't good enough to commit unreviewed. Nothing it changed is merged: rerun `pnpm ddd scan` then `pnpm ddd apply <scan>` to reproduce a run.

## What the first run showed

200 items, $0.31: keep 92, delete 101, summarize 7 (+47/−183 lines across 30 files).
- **Summaries of code comments were broken** (3 of 7): one pulled in the next comment's text, one dropped `@param` names, one started mid-thought.
- **Over-deletes**, expected from the delete-leaning prompt, included the ledger lock rationale, `// a Wednesday`, `// ISO datetime` and what `interviewing` means.
- **ddd pruned its own source**, because `/docs-debt-destroyer/src/` isn't in `.dddignore`.

## Refine

1. Turn summaries off for code comments (keep|delete only; markdown may still summarize), or fix how `apply.ts` rewrites them.
2. Add `/docs-debt-destroyer/src/` to `.dddignore`.
3. Grow the labels: run a scan, review its diff, and add each revert (wrong delete) and each comment you'd have deleted (missed delete) to `eval/gold.json`. Re-pin `ref` to the commit the labels were taken at.
4. Hold some labels out. The current 22–23/26 was tuned with every label visible, so it overstates accuracy.
5. Change `prompts/judge.md` (or `--model`, `--votes`, `--confirm`), then measure with `pnpm ddd eval --reps 2`: wrong deletes, missed deletes, flip rate, cost per item. Keep a change only if it lowers loss on the held-out labels.
6. When a run's diff needs few reverts, merge it, then pick up the Later list in `plan.md`.
