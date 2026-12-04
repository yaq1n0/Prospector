import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Item, Judgement } from "./types";

function asComment(summary: string, original: string, indent: string): string {
  const lines = summary
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (original.trimStart().startsWith("/*")) {
    if (lines.length === 1) return `/** ${lines[0]} */`;
    return ["/**", ...lines.map((l) => `${indent} * ${l}`), `${indent} */`].join("\n");
  }
  return lines.map((l, i) => (i ? indent : "") + "// " + l).join("\n");
}

/** Applies delete/summarize verdicts to one file's text. Items whose text no longer matches are skipped. */
export function applyToText(src: string, edits: { item: Item; j: Judgement }[]): { text: string; applied: number; stale: number } {
  let applied = 0;
  let stale = 0;
  for (const { item: i, j } of [...edits].sort((a, b) => b.item.start - a.item.start)) {
    if (j.verdict === "keep") continue;
    if (src.slice(i.start, i.end) !== i.text) {
      stale++;
      continue;
    }
    let { start, end } = i;
    let repl = "";
    if (i.kind === "md") {
      const heading = i.text.match(/^#{1,6} .*$/m)?.[0];
      const startsWithHeading = !!heading && i.text.startsWith("#");
      if (j.verdict === "summarize") repl = (startsWithHeading ? heading + "\n\n" : "") + j.summary + "\n\n";
      else if (startsWithHeading && heading.startsWith("# ")) repl = heading + "\n\n"; // never drop a file's title
    } else {
      const ls = src.lastIndexOf("\n", start - 1) + 1;
      const le = src.indexOf("\n", end);
      const before = src.slice(ls, start);
      const after = src.slice(end, le === -1 ? src.length : le);
      if (j.verdict === "summarize") repl = asComment(j.summary!, i.text, before.trim() ? "" : before);
      else if (!before.trim() && !after.trim()) {
        start = ls; // whole lines
        end = le === -1 ? src.length : le + 1;
      } else if (!after.trim())
        start = ls + before.trimEnd().length; // trailing comment
      else if (!before.trim()) end += after.length - after.trimStart().length; // block comment before code
    }
    src = src.slice(0, start) + repl + src.slice(end);
    applied++;
  }
  return { text: src, applied, stale };
}

export function applyAll(repo: string, items: Item[], judgements: Judgement[]) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const byFile = new Map<string, { item: Item; j: Judgement }[]>();
  for (const j of judgements) {
    const item = byId.get(j.id);
    if (item && j.verdict !== "keep") byFile.set(item.file, [...(byFile.get(item.file) ?? []), { item, j }]);
  }
  const report: { file: string; applied: number; stale: number }[] = [];
  for (const [file, edits] of byFile) {
    const path = join(repo, file);
    const r = applyToText(readFileSync(path, "utf8"), edits);
    const text = file.endsWith(".md") ? r.text.replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "") : r.text;
    writeFileSync(path, text);
    report.push({ file, applied: r.applied, stale: r.stale });
  }
  return report;
}
