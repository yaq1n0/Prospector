// pnpm sponsors <pull|find|status>   (see USAGE)
import { readFileSync } from "node:fs";
import { ageDays, buildRegister, findSponsor, loadRegister, parseCsv, newestFile, pull, sponsorsDir, STALE_DAYS } from "./sponsors";
import { die, parseArgs, printJson, readStdin } from "./cli-util";

const USAGE = `usage: pnpm sponsors <command>
  pull                                  download the latest register to ${sponsorsDir()} (keeps newest 3)
  find "<company>" [--limit 5]          JSON: suggested yes/unknown/no + candidate registered names
  find --stdin [--limit 5]              one company name per line on stdin -> JSON array
  status                                newest file, age, row count`;

function newestOrDie() {
  const f = newestFile();
  if (!f) die("no sponsor register downloaded yet: run `pnpm sponsors pull`");
  return f;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  const { pos, opts } = parseArgs(rest, ["stdin"]);

  switch (cmd) {
    case "pull": {
      const r = await pull();
      console.log(`saved ${r.rows} rows to ${r.path}\n(from ${r.url})`);
      break;
    }
    case "find": {
      const limit = opts.limit === undefined ? 5 : typeof opts.limit === "string" && /^\d+$/.test(opts.limit) ? Number(opts.limit) : 0;
      if (limit < 1) die(`--limit must be a positive integer (got: ${opts.limit})`);
      const names = opts.stdin
        ? (await readStdin())
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
        : pos.length
          ? [pos.join(" ")]
          : die('usage: pnpm sponsors find "<company>" [--limit 5] | find --stdin');
      const f = newestOrDie();
      const age = ageDays(f.pulledAt);
      if (age > STALE_DAYS) console.error(`warning: sponsor register is ${Math.floor(age)} days old; run \`pnpm sponsors pull\``);
      const register = loadRegister(f.path);
      const results = names.map((n) => findSponsor(n, register, limit));
      printJson(opts.stdin ? results : results[0]);
      break;
    }
    case "status": {
      const f = newestOrDie();
      const csv = readFileSync(f.path, "utf8");
      const register = buildRegister(csv);
      printJson({
        path: f.path,
        pulled_at: f.pulledAt.toISOString(),
        age_days: Math.round(ageDays(f.pulledAt) * 10) / 10,
        stale: ageDays(f.pulledAt) > STALE_DAYS,
        rows: parseCsv(csv).length - 1,
        skilled_worker_orgs: register.length,
      });
      break;
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(2);
  }
}

main().catch((e) => die((e as Error).message));
