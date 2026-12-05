// Personal search/ledger policy knobs in .local/config.json (gitignored; template in .local.example/config.json).
// Missing file or keys fall back to DEFAULTS.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Agent-written data for one skill (gitignored). The repo-root .local/ is the user's; agents write here instead. */
export const skillData = (skill: string, ...parts: string[]) => resolve(REPO_ROOT, ".agents/skills", skill, ".local", ...parts);
/** Agent-written data shared across skills (gitignored), such as the sponsor register cache. */
export const AGENT_DATA = resolve(REPO_ROOT, ".agents/.local");

export interface Config {
  /** add() rejects jobs whose sponsor.status isn't "yes" (unknown/no/missing). */
  requireSponsorMatch: boolean;
  /** A posting at most this many days old counts as fresh. */
  freshDays: number;
  /** Shell command skills run before reading .local/cv.json (for CVs generated from other sources). */
  cvRefreshCommand?: string;
}

export const DEFAULTS: Config = { requireSponsorMatch: true, freshDays: 14 };

/** Read per call so tests (and callers) can point CONFIG_PATH at a temp file. */
export function configPath(): string {
  return process.env.CONFIG_PATH ? resolve(process.env.CONFIG_PATH) : resolve(REPO_ROOT, ".local", "config.json");
}

export function loadConfig(): Config {
  const path = configPath();
  if (!existsSync(path)) return { ...DEFAULTS };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`${path}: invalid JSON (${(e as Error).message})`);
  }
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cmd = typeof c.cvRefreshCommand === "string" && c.cvRefreshCommand.trim() ? c.cvRefreshCommand.trim() : undefined;
  return {
    requireSponsorMatch: typeof c.requireSponsorMatch === "boolean" ? c.requireSponsorMatch : DEFAULTS.requireSponsorMatch,
    freshDays: typeof c.freshDays === "number" && c.freshDays > 0 ? c.freshDays : DEFAULTS.freshDays,
    ...(cmd ? { cvRefreshCommand: cmd } : {}),
  };
}
