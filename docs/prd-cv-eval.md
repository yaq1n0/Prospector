# PRD: CV refine-evaluate loop

## Problem
Refine proposes CV changes from a keyword gap analysis, but nothing tests whether a change helps. CV advice is mostly convention, and an agent with a long context agrees with itself.

## Goals
1. **Optimal for the readers that screen it:** the ATS parser and LLM screener, then a human skimming it.
2. **Every element earns its place.** Removing any part lowers the score, and each change beats the version before it by more than noise.
3. **Separate real effects from method weakness.** Controls, repeat runs and held-out jobs make the gap between noise and effect visible.
4. **Truthful.** Only facts the user has confirmed. A screener rewarding a claim never makes it true.
5. **Cheap and fast.** A cheap model screens, a stronger model confirms, and calls run in parallel.
6. **Stop when done.** The loop ends when no sensible change still wins, and says how sure it is.

## Non-goals
- Measuring the human skim. The loop states this gap; the user checks it.
- Committing or publishing anything. `apply` writes only `.local/cv.json` or a proposed copy (Principle 3).
- A UI view.
- Optimising anything the user hasn't decided to put on the CV, such as visa or location lines. The user can ask for a one-off test.
- Editing the CV's real source, or checking the page layout. Both belong to the user.

## Boundary
Prospector is generic: anyone can clone it, supply `.local/cv.json` (JSON Resume) and their own ledger, and run this. It reads `.local/cv.json` (after `cvRefreshCommand`), never the CV's real source, and writes only inside the repo:
- a plain `.local/cv.json` is updated in place (`.bak` kept);
- a symlinked or generated one is left alone, and the result goes to `.agents/skills/refine/.local/cv.proposed.json` for the user to carry to their source.

## User flow
1. The user runs `/refine`, or asks to optimise the CV.
2. The agent runs the loop in refine's `SKILL.md`:
   - init, jobs and controls;
   - ablate;
   - propose and compare one change at a time;
   - get the user's confirmation for any new claim;
   - fresh-context advisor review each round;
   - repeat until a round accepts nothing.
3. `pnpm cv-eval apply <final>`, then a short report: what changed and its numbers, what was cut, confidence, and what wasn't tested.

## Design
**Entry point:** `pnpm cv-eval` (`src/cv-eval-cli.ts`; logic in `src/cv-eval/`). `pnpm cv-eval help` documents everything an agent needs.

| Command | Does |
|---|---|
| `new <from> <name>` | Copies a variant for the agent to edit (one change per variant). |
| `init` | Copies `.local/cv.json` to `variants/base.json` and `variants/original.json`. |
| `jobs` | Builds the job set from the ledger, best fit first: 14 eval jobs (used for tuning) and 8 held-out jobs (used only to confirm). `--since <date>` keeps only recent postings. |
| `controls` | Runs three controls with both models: an identical copy, which must tie; a generic filler line, whose net becomes each model's bar; and a repeated keyword, which must earn nothing. It warns if the judges misbehave. |
| `compare <base> <variant...>` | Haiku on the eval jobs; a clear Haiku loss (≤ −0.5) stops there. Otherwise Sonnet decides: **accept** if it beats the bar by 0.15 on eval and isn't worse on held-out jobs, **reject** if it loses by as much, otherwise **noise**. |
| `ablate` | Removes each bullet, project, course list, skills row and section (except experience entries) in turn. Removal **reject** means the element earns its place; **noise** marks a cut candidate. |
| `score <variant...>` | Sonnet recruiter score by job group, plus advances. An outcome check only; it never decides. |
| `apply <variant>` | Writes the variant as described under Boundary, and warns if it is over 3% longer than the original. |

**Details:**
- **Variants:** JSON Resume files in the work dir (`.agents/skills/refine/.local/cv-eval/`). Screeners see them rendered as markdown (`src/cv-eval/text.ts`), the closest thing to what an LLM screener receives.
- **Judging:** `claude -p` with tools off and JSON-only replies, at most 24 calls in parallel. Results are cached by content (an edited variant never reuses a stale result) and logged to `results.jsonl`.

## Success
- On a fresh run, the loop reproduces this round's main findings without hand-written scripts:
  - Truthful specifics in bullets beat generic ones.
  - Each removal loses.
  - Filler and repeated keywords earn nothing.
- Every applied change has a logged Sonnet result above the bar, and no claim is unconfirmed.
- A full run, from building the job set to the report, takes one session at no more than the budget.
