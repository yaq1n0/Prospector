// Dev-server JSON API over src/ledger.ts. Every request goes through the ledger module,
// which reads the jsonl fresh, so CLI/agent writes show up on refresh.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { readAll, get, add, update, DuplicateError, normaliseUrl } from "../src/ledger";
import { STATUSES, type Status } from "../src/types";
import { loadConfig } from "../src/config";

const ROOT = path.resolve(import.meta.dirname, "..");
const RESEARCH_DIR = path.join(ROOT, ".agents", "skills", "research", ".local", "briefs");

function send(res: ServerResponse, code: number, body: unknown) {
  res.statusCode = code;
  res.setHeader("Content-Type", typeof body === "string" ? "text/plain; charset=utf-8" : "application/json");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let data = "";
  for await (const chunk of req) data += chunk;
  return data ? JSON.parse(data) : {};
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
/** manual:<company-slug>:<url hash>. The url hash keeps two postings of the same company+role distinct
 *  (url duplicates are still caught by the ledger); "co" stands in when the name has no Latin letters/digits. */
const manualId = (company: string, url: string) =>
  `manual:${slug(company) || "co"}:${createHash("sha256").update(normaliseUrl(url)).digest("hex").slice(0, 8)}`;

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const [, , resource, rawId] = url.pathname.split("/"); // "", "api", resource, id
  const id = rawId ? decodeURIComponent(rawId) : undefined;

  if (resource === "jobs" && !id && req.method === "GET") return send(res, 200, readAll());

  if (resource === "jobs" && !id && req.method === "POST") {
    const b = await readBody(req);
    const company = str(b.company),
      role = str(b.role),
      jobUrl = str(b.url);
    if (!company || !role || !jobUrl) return send(res, 400, { error: "company, role and url are required" });
    const status = (STATUSES as readonly string[]).includes(b.status as string) ? (b.status as Status) : "applied";
    const source = str(b.source) ?? "manual";
    const job = { id: manualId(company, jobUrl), company, role, url: jobUrl, status, source, location: str(b.location), notes: str(b.notes) };
    try {
      return send(res, 201, add(job));
    } catch (e) {
      if (e instanceof DuplicateError) return send(res, 409, { error: e.message, existing: e.existing });
      throw e;
    }
  }

  if (resource === "jobs" && id && req.method === "PATCH") {
    if (!get(id)) return send(res, 404, { error: "not found" });
    const b = await readBody(req);
    const patch: { status?: Status; notes?: string | null } = {};
    if (b.status !== undefined) {
      if (!(STATUSES as readonly string[]).includes(b.status as string)) return send(res, 400, { error: "bad status" });
      patch.status = b.status as Status;
    }
    if (typeof b.notes === "string") patch.notes = b.notes.trim() || null; // empty clears the field
    if (!Object.keys(patch).length) return send(res, 400, { error: "nothing to update (status, notes)" });
    return send(res, 200, update(id, patch, str(b.note)));
  }

  if (resource === "config" && req.method === "GET") {
    const { requireSponsorMatch, freshDays } = loadConfig(); // not cvRefreshCommand: the UI has no use for a shell command
    return send(res, 200, { requireSponsorMatch, freshDays });
  }

  if (resource === "research" && id && req.method === "GET") {
    const job = get(id);
    if (!job?.research) return send(res, 404, { error: "no research" });
    const file = path.resolve(ROOT, job.research);
    if (!file.startsWith(RESEARCH_DIR + path.sep)) return send(res, 403, { error: "research path outside .agents/skills/research/.local/briefs" });
    try {
      return send(res, 200, readFileSync(file, "utf8"));
    } catch {
      return send(res, 404, { error: "research file missing" });
    }
  }

  send(res, 404, { error: "unknown route" });
}

export function ledgerApi(): Plugin {
  return {
    name: "ledger-api",
    configureServer(server) {
      server.middlewares.use("/api", (req, res) => {
        req.url = "/api" + (req.url ?? ""); // connect strips the mount prefix
        handle(req, res).catch((e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }));
      });
    },
  };
}
