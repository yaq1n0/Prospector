// pnpm ledger <command> ...   (see USAGE). JSON out for reads, one-line confirmations for writes.
import { add, DuplicateError, find, get, isStatus, ledgerPath, readAll, update, type NewJob } from "./ledger";
import { STATUSES } from "./types";
import { die, parseArgs, printJson, readStdin } from "./cli-util";

const USAGE = `usage: pnpm ledger <command>
  add '<json>' | add < file.json      add a job, or a JSON array of jobs (duplicates skipped)
  set <id> <status> [--note "..."]    change status (appends history)
  update <id> '<json patch>'          shallow-merge fields (null removes a field)
  get <id>                            print one job as JSON
  list [--status a,b] [--company x] [--fields id,company,role,status]
  has <url-or-id>                     prints "<id>: <status>" and exits 0, or "not in ledger" and exits 1
  stats                               counts per status
statuses: ${STATUSES.join(", ")}
ledger file: ${ledgerPath()}`;

function parseJson(text: string, what: string): any {
  try {
    return JSON.parse(text);
  } catch (e) {
    die(`invalid JSON for ${what}: ${(e as Error).message}`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  const { pos, opts } = parseArgs(rest);

  switch (cmd) {
    case "add": {
      const text = pos[0] ?? (await readStdin());
      if (!text.trim()) die("add: pass JSON as an argument or on stdin");
      const input = parseJson(text, "add");
      const items: NewJob[] = Array.isArray(input) ? input : [input];
      const added: string[] = [];
      const skipped: { id: string; reason: string }[] = []; // duplicates
      const invalid: { id: string; reason: string }[] = [];
      for (const item of items) {
        try {
          added.push(add(item).id);
        } catch (e) {
          (e instanceof DuplicateError ? skipped : invalid).push({ id: item?.id, reason: (e as Error).message });
        }
      }
      if (Array.isArray(input)) printJson({ added, skipped, invalid });
      else if (added.length) console.log(`added ${added[0]}`);
      else die(`not added: ${[...skipped, ...invalid][0].reason}`);
      if (invalid.length) process.exitCode = 2;
      break;
    }
    case "set": {
      const [id, status] = pos;
      if (!id || !status) die('usage: pnpm ledger set <id> <status> [--note "..."]');
      if (!isStatus(status)) die(`invalid status: ${status} (expected one of ${STATUSES.join(", ")})`);
      const note = typeof opts.note === "string" ? opts.note : undefined;
      const job = update(id, { status }, note);
      console.log(`${job.id}: ${job.status}`);
      break;
    }
    case "update": {
      const [id, text] = pos;
      if (!id || !text) die("usage: pnpm ledger update <id> '<json patch>'");
      const job = update(id, parseJson(text, "update"));
      console.log(`updated ${job.id}`);
      break;
    }
    case "get": {
      const job = pos[0] ? get(pos[0]) : die("usage: pnpm ledger get <id>");
      if (!job) die(`no job with id: ${pos[0]}`);
      printJson(job);
      break;
    }
    case "list": {
      let jobs = readAll();
      if (typeof opts.status === "string") {
        const want = opts.status.split(",");
        jobs = jobs.filter((j) => want.includes(j.status));
      }
      if (typeof opts.company === "string") {
        const c = opts.company.toLowerCase();
        jobs = jobs.filter((j) => j.company.toLowerCase().includes(c));
      }
      if (typeof opts.fields === "string") {
        const fields = opts.fields.split(",");
        printJson(jobs.map((j) => Object.fromEntries(fields.map((f) => [f, (j as any)[f]]))));
      } else printJson(jobs);
      break;
    }
    case "has": {
      if (!pos[0]) die("usage: pnpm ledger has <url-or-id>");
      const job = find(pos[0]);
      console.log(job ? `${job.id}: ${job.status}` : "not in ledger");
      process.exit(job ? 0 : 1);
    }
    case "stats": {
      const counts: Record<string, number> = {};
      for (const j of readAll()) counts[j.status] = (counts[j.status] ?? 0) + 1;
      printJson(counts);
      break;
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(2);
  }
}

main().catch((e) => die((e as Error).message));
