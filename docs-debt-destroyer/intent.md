# docs-debt-destroyer: intent

## Problem
Agents write too much prose (comments, docstrings, .md files) and believe whatever they read. Each line is an unchecked claim about the code, and it goes stale faster as agents change code faster. Agent wikis fail in codebases for the same reason.

## Hypothesis
Most repo prose is either recoverable from the code (what/how) or belongs elsewhere (git history, PRs). Aggressive removal won't hurt agent performance. If it does, whatever caused the dip tells us which docs mattered.

## Solution
Find every piece of prose, ask a small cheap judge whether it earns its place, and delete by default. Docs a person or an agent loop maintains are out of scope.

## Design decisions
- **keep / delete / summarize.** No "unsure": it gives the judge somewhere to hedge, which is the bias we're countering. Summarize keeps only the part that earns its place.
- **Over-delete.** A wrong delete is cheap: the code is the source of truth, and with agentic development re-deriving an implementation detail is trivial. Keeping noise isn't: every redundant comment is an unchecked claim. Eval weighs wrong and missed deletes equally.
- **Git is the undo.** Deletions land as commits, never as silent edits.
- **Scope is set by `.dddignore`** (gitignore syntax), maintained by hand. Typical entries: `README.md`, design docs, `*.a.md`, `AGENTS.md`, `CLAUDE.md`, skills, prompts. Agent instructions aren't debt: skill and agent refinement loops already prune them. Deciding a document's type is nuanced and rarely changes, so a person does it, not the judge. No co-author trailer check: trailers are often turned off.
- **Taste is the ground truth.** The judge is tuned until it matches human labels (`eval/gold.json`); rediscoverability is never tested at runtime.
- **Re-review when the code moves.** A kept item stays cleared until its text or its surrounding code changes.

## Keep test (what the judge asks)
- **Obviousness:** would a competent reader of the surrounding code already know this?
- **Rediscoverability:** could they find it in the code, types, tests or git history?
- **Why:** does it state a reason, constraint, rejected alternative or observed behaviour the code can't show? (Added after the first dogfood run: the judge read "the code shows how" as "the code shows why".)

The exact prompt is `prompts/judge.md`, tuned against the labels.

## Non-goals
- Benchmarks or performance claims. The deliverable is a tool plus an anecdote.
- Generating docs.
- Languages beyond TypeScript/JavaScript, CSS, YAML/JSONC and markdown for now (Python next).

## Outcome
Run it on a real repo, keep working there, report what got reverted. If it sucks, that's a result.
