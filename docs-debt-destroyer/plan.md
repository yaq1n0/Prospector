# docs-debt-destroyer: plan

## MVP (built)
`extract → judge → apply`, plus `eval` to tune the judge. Run with `pnpm ddd` from the repo to clean.

| Command | Does |
|---|---|
| `list` | Items that would be judged, by file. |
| `scan` | Judges every item; writes `.ddd/scan-<time>.jsonl` (judgements with their items). |
| `apply <scan>` | Deletes/summarizes in the working tree, skipping items whose text changed since the scan. Git is the undo: review the diff, commit yourself. |
| `eval` | Scores a judge against `eval/gold.json` over repeat runs: wrong deletes, missed deletes, flip rate, cost per item. |

- **Extract** (`src/extract.ts`): oxc-parser comments for TS/JS (adjacent own-line `//` comments merged), CSS, YAML and JSONC comments, markdown split at headings (front matter skipped). Tool directives are never items; narration ("previously", "refactored", bare TODO) is deleted without asking the judge.
- **Judge** (`src/judge.ts`, prompt in `prompts/judge.md`): headless `claude -p --safe-mode` with read-only search tools, so the user's and the repo's CLAUDE.md/AGENTS.md stay out of its context. Options: model, majority of N votes, and a confirming model that must agree before a delete is final. Unparseable replies delete (the bias).
- **Apply** (`src/apply.ts`): whole-line, trailing and block comments; summaries rewritten as comments at the original indentation; a file's `#` title is never dropped.
- **Eval** (`src/eval.ts`): runs the judge on the labelled items in a temporary worktree at the commit the labels refer to. Loss = wrong deletes + missed deletes.

## Judge result
Default: Haiku, 1 vote, `prompts/judge.md` (concrete keep/delete lists, "unsure → delete"). On the labels over 2 runs: 22–23/26 agree, 2–3 wrong deletes, 1 missed, 4% flips, $0.0011/item (about $0.20 to scan Prospector). Haiku with Sonnet confirming deletes never wrongly deleted but kept 3 of 5 deletes at 7× the cost; rejected as too conservative.

## Labels
`eval/taste.md` is what the user filled in (blank = accepted the suggestion); `eval/gold.json` is derived from it. 26 items from Prospector, chosen to be hard, so rates on it overstate whole-repo error. Two labels are left out (`excluded` in gold.json): document-type calls are made by hand, not by the judge.

## Later
- **Ledger:** skip items whose text and context are unchanged since they were last kept, so a nightly run only judges what moved.
- **Nightly job** on a repo, opening a PR.
- **Python adapter** (comments, docstrings; insert `pass` when a body empties).
- **Revert log:** record which deletions get reverted, the outcome the tool is judged on.
- Move to its own repo.
