import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import { configPath, DEFAULTS, loadConfig } from "./config";
import { add, DuplicateError, get, normaliseUrl, readAll, REPO_ROOT, update } from "./ledger";

const job = (over: Record<string, unknown> = {}) => ({
  id: "greenhouse:acme:1",
  company: "Acme",
  role: "Engineer",
  url: "https://boards.greenhouse.io/acme/jobs/1",
  source: "greenhouse",
  ...over,
});

let dir: string;
/** Point CONFIG_PATH at a temp config.json with these contents (string = raw file text). */
const setConfig = (c: Record<string, unknown> | string) => {
  writeFileSync(process.env.CONFIG_PATH!, typeof c === "string" ? c : JSON.stringify(c));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ledger-"));
  process.env.LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.CONFIG_PATH = join(dir, "config.json");
  setConfig({ requireSponsorMatch: false });
});

describe("ledger", () => {
  it("adds with defaults and an initial history entry", () => {
    const j = add(job());
    expect(j.status).toBe("suggested");
    expect(j.found_at).toBeTruthy();
    expect(j.history).toEqual([{ status: "suggested", at: expect.any(String) }]);
    expect(get(j.id)).toEqual(j);
  });

  it("rejects duplicate id", () => {
    add(job());
    expect(() => add(job({ url: "https://example.com/other" }))).toThrow(DuplicateError);
  });

  it("rejects duplicate url after normalisation", () => {
    add(job());
    expect(() => add(job({ id: "x", url: "http://www.boards.greenhouse.io/acme/jobs/1/?utm_source=hn#apply" }))).toThrow(/duplicate url/);
    expect(normaliseUrl("https://x.com/a?gh_jid=1")).not.toBe(normaliseUrl("https://x.com/a?gh_jid=2"));
  });

  it("status update appends history with note; other fields merge", () => {
    add(job());
    update("greenhouse:acme:1", { status: "applied" }, "via site");
    const j = update("greenhouse:acme:1", { salary: "£80k", notes: "x" });
    expect(j.status).toBe("applied");
    expect(j.salary).toBe("£80k");
    expect(j.history.map((h) => h.status)).toEqual(["suggested", "applied"]);
    expect(j.history[1].note).toBe("via site");
    expect(update(j.id, { notes: null }).notes).toBeUndefined();
  });

  it("rejects invalid status, sponsor status, unknown and missing fields", () => {
    expect(() => add(job({ status: "maybe" }))).toThrow(/invalid status/);
    expect(() => add(job({ company: "" }))).toThrow(/company/);
    expect(() => add(job({ sponsor: { status: "perhaps", checked_at: "2026-01-01" } }))).toThrow(/sponsor.status/);
    add(job());
    expect(() => update("greenhouse:acme:1", { status: "nope" })).toThrow(/invalid status/);
    expect(() => update("greenhouse:acme:1", { colour: "red" })).toThrow(/unknown field/);
    expect(() => update("greenhouse:acme:1", { id: "y" })).toThrow(/cannot be updated/);
    expect(get("greenhouse:acme:1")!.status).toBe("suggested"); // failed updates don't write
  });

  it("file stays valid JSONL, one job per line", () => {
    for (let i = 0; i < 5; i++) add(job({ id: `j${i}`, url: `https://x.com/${i}` }));
    update("j2", { status: "skipped" });
    const lines = readFileSync(process.env.LEDGER_PATH!, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(5);
    lines.forEach((l) => JSON.parse(l));
    expect(readAll().map((j) => j.id)).toEqual(["j0", "j1", "j2", "j3", "j4"]);
  });

  it("concurrent CLI adds all persist (lock around read-modify-write)", async () => {
    const run = promisify(execFile);
    const tsx = join(REPO_ROOT, "node_modules/.bin/tsx");
    const cli = join(REPO_ROOT, "src/ledger-cli.ts");
    const n = 8;
    await Promise.all(
      Array.from({ length: n }, (_, i) => run(tsx, [cli, "add", JSON.stringify(job({ id: `c:${i}`, url: `https://example.com/${i}` }))], { env: process.env })),
    );
    expect(
      readAll()
        .map((j) => j.id)
        .sort(),
    ).toEqual(Array.from({ length: n }, (_, i) => `c:${i}`).sort());
  }, 60_000);

  it("rejects a malformed posted_at", () => {
    expect(() => add(job({ posted_at: "1 Dec 2026" }))).toThrow(/posted_at/);
    expect(() => add(job({ posted_at: "2026-02-30" }))).toThrow(/posted_at/);
    expect(() => add(job({ posted_at: "2026-13-45" }))).toThrow(/posted_at/);
    expect(add(job({ posted_at: "2026-12-01" })).posted_at).toBe("2026-12-01");
  });
});

describe("config", () => {
  it("falls back to defaults for a missing file or missing keys", () => {
    process.env.CONFIG_PATH = join(dir, "nope.json");
    expect(loadConfig()).toEqual(DEFAULTS);
    process.env.CONFIG_PATH = join(dir, "config.json");
    setConfig({ freshDays: 7 });
    expect(loadConfig()).toEqual({ ...DEFAULTS, freshDays: 7 });
    setConfig("{oops");
    expect(() => loadConfig()).toThrow(/invalid JSON/);
  });

  it("defaults to .local/config.json and the sponsor gate on", () => {
    delete process.env.CONFIG_PATH;
    expect(configPath()).toBe(join(REPO_ROOT, ".local", "config.json"));
    expect(DEFAULTS).toEqual({ requireSponsorMatch: true, freshDays: 14 });
  });

  it("reads cvRefreshCommand only when it is a non-empty string", () => {
    setConfig({ cvRefreshCommand: "  make cv  " });
    expect(loadConfig().cvRefreshCommand).toBe("make cv");
    setConfig({ cvRefreshCommand: "" });
    expect(loadConfig()).not.toHaveProperty("cvRefreshCommand");
    setConfig({ cvRefreshCommand: 3 });
    expect(loadConfig()).not.toHaveProperty("cvRefreshCommand");
  });
});

describe("requireSponsorMatch", () => {
  const sponsor = (status: string) => ({ sponsor: { status, checked_at: "2026-12-01T00:00:00Z" } });

  it("add() rejects jobs whose sponsor isn't confirmed; status changes on existing rows still work", () => {
    add(job({ ...sponsor("unknown") })); // added while the gate was off
    setConfig({ requireSponsorMatch: true });
    expect(() => add(job({ id: "a", url: "https://x.com/a", ...sponsor("unknown") }))).toThrow(/sponsor not confirmed/);
    expect(() => add(job({ id: "b", url: "https://x.com/b", ...sponsor("no") }))).toThrow(/sponsor not confirmed/);
    expect(() => add(job({ id: "c", url: "https://x.com/c" }))).toThrow(/sponsor not confirmed.*missing/);
    expect(add(job({ id: "d", url: "https://x.com/d", ...sponsor("yes") })).id).toBe("d");
    expect(update("greenhouse:acme:1", { status: "skipped" }, "sponsor unconfirmed").status).toBe("skipped");
    expect(readAll().map((j) => j.id)).toEqual(["greenhouse:acme:1", "d"]);
  });

  it("bulk CLI add reports unconfirmed sponsors as invalid instead of crashing", async () => {
    setConfig({ requireSponsorMatch: true });
    const run = promisify(execFile);
    const items = [job({ id: "ok", url: "https://x.com/ok", ...sponsor("yes") }), job({ id: "bad", url: "https://x.com/bad", ...sponsor("unknown") })];
    const res = await run(join(REPO_ROOT, "node_modules/.bin/tsx"), [join(REPO_ROOT, "src/ledger-cli.ts"), "add", JSON.stringify(items)], {
      env: process.env,
    }).catch((e) => e); // exit code 2 when anything is invalid
    const out = JSON.parse(res.stdout);
    expect(out.added).toEqual(["ok"]);
    expect(out.invalid).toEqual([{ id: "bad", reason: expect.stringMatching(/sponsor not confirmed/) }]);
    expect(res.code).toBe(2);
  }, 30_000);
});
