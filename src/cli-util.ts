// Tiny helpers shared by the CLIs.

/** Split argv into positionals and `--flag value` / `--flag` (boolean) options. */
export function parseArgs(argv: string[], booleans: string[] = []): { pos: string[]; opts: Record<string, string | true> } {
  const pos: string[] = [];
  const opts: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue; // `pnpm x -- args` style
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) opts[k] = v;
      else if (booleans.includes(k) || i + 1 >= argv.length) opts[k] = true;
      else opts[k] = argv[++i];
    } else pos.push(a);
  }
  return { pos, opts };
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

/** Print the message to stderr and exit 2 (1 is reserved for "not found" answers like `has`). */
export function die(msg: string): never {
  console.error(msg);
  process.exit(2);
}

export const printJson = (v: unknown) => console.log(JSON.stringify(v, null, 2));
