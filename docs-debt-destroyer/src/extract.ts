import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ignore from "ignore";
import { parseSync } from "oxc-parser";
import type { Item, Kind } from "./types";

// Tool directives, not prose: never touched.
const DIRECTIVE =
  /^\s*(#!|SPDX|Copyright|noqa|type: ignore|pyright:|@ts-|eslint-|oxlint-|prettier-ignore|istanbul|c8 |-\*- coding|\/ <reference|markdownlint-)/;
const NARRATION =
  /\b(now uses|no longer|previously|instead of|changed (to|from)|updated to|fixed (a )?bug|refactored|as requested|per review|added for)\b|^\s*(TODO|FIXME)\b(?![^\n]*(https?:|@|#\d))/i;
const CONTEXT_LINES = 40;

const JS = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export function extractFile(file: string, src: string): Item[] {
  const items: Item[] = [];
  const push = (kind: Kind, start: number, end: number) => {
    const text = src.slice(start, end);
    if (DIRECTIVE.test(text.replace(/^\s*(\/\/|\/\*+|#|\*)\s*/, ""))) return;
    const context = kind === "md" ? "" : src.slice(end).replace(/^\n/, "").split("\n").slice(0, CONTEXT_LINES).join("\n");
    const line = src.slice(0, start).split("\n").length;
    const id = createHash("sha256").update(`${file}\n${text}\n${context}`).digest("hex").slice(0, 12);
    items.push({ id, file, kind, start, end, line, text, context, narration: NARRATION.test(text) });
  };
  const ownLine = (start: number) => !src.slice(src.lastIndexOf("\n", start - 1) + 1, start).trim();

  if (JS.test(file)) {
    const groups: { type: string; start: number; end: number; own: boolean }[] = [];
    for (const c of parseSync(file, src).comments) {
      const g = groups.at(-1);
      const own = ownLine(c.start);
      if (g && g.own && own && g.type === "Line" && c.type === "Line" && /^[ \t]*\n[ \t]*$/.test(src.slice(g.end, c.start))) g.end = c.end;
      else groups.push({ type: c.type, start: c.start, end: c.end, own });
    }
    for (const g of groups) push("comment", g.start, g.end);
  } else if (file.endsWith(".css")) {
    for (const m of src.matchAll(/\/\*[\s\S]*?\*\//g)) push("comment", m.index, m.index + m[0].length);
  } else if (/\.(ya?ml|jsonc)$/.test(file)) {
    const marker = file.endsWith(".jsonc") ? "\\/\\/" : "#";
    // own-line or after whitespace; adjacent comment lines merged
    const re = new RegExp(`(?<=^|[ \\t])${marker}[^\\n]*(\\n[ \\t]*${marker}[^\\n]*)*`, "gm");
    for (const m of src.matchAll(re)) push("comment", m.index, m.index + m[0].length);
  } else if (file.endsWith(".md")) {
    const body = src.startsWith("---\n") ? src.indexOf("\n---", 4) + 4 : 0; // front matter is config
    const heads = [...src.matchAll(/^#{1,6} .*$/gm)].map((m) => m.index).filter((i) => i > body);
    const cuts = [body, ...heads, src.length];
    for (let i = 0; i < cuts.length - 1; i++) if (src.slice(cuts[i], cuts[i + 1]).trim()) push("md", cuts[i], cuts[i + 1]);
  }
  return items;
}

/** Tracked, non-symlink files of the repo at `repo`, minus .dddignore matches. */
export function listFiles(repo: string): string[] {
  const ig = ignore();
  const dddignore = join(repo, ".dddignore");
  if (existsSync(dddignore)) ig.add(readFileSync(dddignore, "utf8"));
  return execFileSync("git", ["ls-files", "-s"], { cwd: repo, encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"))
    .filter(([meta]) => !meta.startsWith("120000")) // symlinks
    .map(([, path]) => path)
    .filter((f) => !ig.ignores(f));
}

export function extract(repo: string, only?: (file: string) => boolean): Item[] {
  return listFiles(repo)
    .filter((f) => !only || only(f))
    .filter((f) => existsSync(join(repo, f)))
    .flatMap((f) => extractFile(f, readFileSync(join(repo, f), "utf8")));
}
