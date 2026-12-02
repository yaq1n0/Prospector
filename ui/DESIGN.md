# Ledger UI design notes

Inspired by Linear's Triage view and issue list (linear.app/docs: Triage, Display options, Custom views;
"How we redesigned the Linear UI"; "Behind the latest design refresh"). Inspiration only: no Linear name,
logo, fonts, purple brand colour or assets. Keep the UI consistent with these notes when changing it.

## Principles
1. **The list is the product.** Sidebar (views) | list | detail. The detail pane shows the selected row;
   nothing opens a page. Structure is felt, not seen: few separators, soft hairlines, no cards, no shadows
   except on floating layers (command menu, toast).
2. **Greyscale first, colour only for meaning.** Neutral greys for text and chrome. Colour is reserved for
   status icons, the "fresh" posting age (green, the strongest reply predictor), sponsor warnings and the
   single accent used for focus/selection. Never decorate with colour.
3. **Dense, single-glance rows.** Row = select box, status icon, fit score, company, role, (fit reason,
   muted, ellipsised), location, posting age. Fixed-width right-aligned meta columns so the eye scans down.
   Show a field only when it carries information (sponsor only when not "yes").
4. **Status iconography over labels.** 14px circular icons that encode progress: dashed circle = suggested
   (untriaged), pie 1/3 = applied, pie 2/3 = interviewing, filled check = offer; closed outcomes are muted
   (slashed circle = skipped, x = rejected/withdrawn, clock = ghosted). Same icon everywhere.
5. **Type scale is small and quiet.** System UI sans, 13px base, 12px meta, 11.5px group headers, 17px detail
   title. Weight (500/600) and grey level create hierarchy, not size. Tabular numerals for scores and ages.
6. **Keyboard-first, mouse-complete.** Every action has a single key and a ⌘K command; every key is
   discoverable in ⌘K (also `?`). Esc always backs out one level (menu, note prompt, selection, search).
7. **Triage is queue-to-zero.** In Triage (suggested, best fit first) each decision removes the row and the
   next one is selected; a toast confirms with Undo (`z`). Bulk: `x` to select, then any status key.
   An empty queue is a calm "done" state, not an error.
8. **Views = filter + display options.** Built-in views (Triage, Fresh, Active, All, closed statuses), each
   remembering its own sort, grouping (status / posting week / none) and visible fields in localStorage.
9. **Motion only answers actions.** 100-150ms fades for menu/toast; no entrance animations; respect
   prefers-reduced-motion.
10. **Light and dark are equals.** Both themes come from the same small set of CSS variables
    (bg, panel, raised, fg, muted, faint, line, hover, sel, accent + status colours). Theme follows the OS,
    overridable from ⌘K.

## Keyboard map
| Keys | Action |
|---|---|
| ⌘K, `?` | Command menu (actions, views, display, jump to job) |
| j / k, ↓ / ↑ | Move selection |
| x, ⇧↓/⇧↑ | Toggle row in multi-select / extend |
| a s i y r h w u | Status: applied, skipped, interviewing, offer, rejected, gHosted, withdrawn, suggested (bulk when rows are selected); ⇧+key asks for a note |
| z | Undo last status change |
| o / n / c | Open posting / edit notes / add job |
| / , f | Search / fresh-only filter |
| ⇧L | Reload the ledger from disk |
| g then t f a e | Go to Triage / Fresh / Active / Everything; `[` `]` cycle views |
| Esc | Back out one level |

## Empty and loading states
Loading: a few faint placeholder rows, no spinner. Empty: one sentence saying why the list is empty and
the one key that changes it (e.g. "Press f to include older postings").

## Keep it cheap
No UI framework, no command-menu dependency; plain React + one CSS file. Logic that can be tested
(filters, sorting, grouping) lives in `ui/src/views.ts`.
