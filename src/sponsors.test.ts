import { describe, expect, it } from "vitest";
import { buildRegister, findSponsor, parseCsv } from "./sponsors";

const CSV = [
  "Organisation Name,Town/City,County,Type & Rating,Route",
  "Acme Widgets Ltd,Knutsford,,Worker (A rating),Skilled Worker",
  "Globex Bank Ltd,London,,Worker (A rating),Skilled Worker",
  'Globex Bank Ltd,London ,,Worker (A rating),"Global Business Mobility: Senior or Specialist Worker"',
  '"Smith, Jones & Co LLP",Leeds,West Yorkshire,Worker (A rating),Skilled Worker',
  "Only Creative Ltd,Bristol,,Temporary Worker (A rating),Creative Worker",
  "Swissport GB Limited,Runcorn,Cheshire,Worker (A rating),Skilled Worker",
  "Nestlé UK Ltd,York,,Worker (A rating),Skilled Worker",
  "Ltd,Nowhere,,Worker (A rating),Skilled Worker",
  "Digital Moneybox Limited,London,,Worker (A rating),Skilled Worker",
  "AgileBits UK Ltd t/a 1Password,London,,Worker (A rating),Skilled Worker",
  "Cleo Care Homes Ltd,Leeds,,Worker (A rating),Skilled Worker",
].join("\r\n");

const reg = buildRegister(CSV);

describe("sponsors", () => {
  it("parses quoted fields and keeps only Skilled Worker orgs, merging routes", () => {
    expect(parseCsv(CSV)[4][0]).toBe("Smith, Jones & Co LLP");
    expect(reg.map((o) => o.name)).not.toContain("Only Creative Ltd");
    expect(reg.find((o) => o.name === "Globex Bank Ltd")!.routes).toHaveLength(2);
  });

  it("exact match", () => {
    const r = findSponsor("Smith Jones and Co", reg);
    expect(r.suggested).toBe("yes");
    expect(r.match).toBe("Smith, Jones & Co LLP");
  });

  it("suffix-stripped match", () => {
    const r = findSponsor("Acme Widgets", reg);
    expect(r).toMatchObject({ suggested: "yes", match: "Acme Widgets Ltd" });
    expect(r.candidates[0].score).toBe(1);
  });

  it("trading name that prefixes the registered name is a candidate, not a yes", () => {
    const r = findSponsor("Globex", reg);
    expect(r).toMatchObject({ suggested: "unknown", match: "Globex Bank Ltd" });
  });

  it("brand inside a longer legal name is a candidate, never a yes", () => {
    expect(findSponsor("Moneybox", reg)).toMatchObject({ suggested: "unknown", match: "Digital Moneybox Limited" });
    const r = findSponsor("1Password", reg);
    expect(r).toMatchObject({ suggested: "unknown", match: "AgileBits UK Ltd t/a 1Password" });
    expect(r.candidates[0].score).toBe(0.85);
  });

  it("short brands don't match words inside other names", () => {
    expect(findSponsor("Care", reg).suggested).toBe("no");
  });

  it("clear non-match", () => {
    expect(findSponsor("Definitely Not A Company", reg).suggested).toBe("no");
    expect(findSponsor("Only Creative", reg).suggested).toBe("no"); // not a Skilled Worker sponsor
  });

  it("ignores accents", () => {
    expect(findSponsor("Nestle", reg)).toMatchObject({ suggested: "yes", match: "Nestlé UK Ltd" });
    expect(findSponsor("Nestlé", reg)).toMatchObject({ suggested: "yes", match: "Nestlé UK Ltd" });
  });

  it("a query with no matchable tokens is a no with no candidates", () => {
    for (const q of ["株式会社", "---", ""]) expect(findSponsor(q, reg)).toEqual({ query: q, suggested: "no", candidates: [] });
  });
});

describe("cached register filenames", () => {
  it("picks the newest ISO 8601 basic UTC file and parses its timestamp", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "sponsors-"));
    for (const f of ["sponsors-20261130T235959Z.csv", "sponsors-20261202T013800Z.csv", "sponsors-2026-12-03T0900.csv", "notes.txt"])
      writeFileSync(join(dir, f), "");
    process.env.SPONSORS_DIR = dir;
    try {
      const { newestFile } = await import("./sponsors");
      const f = newestFile()!;
      expect(f.path).toBe(join(dir, "sponsors-20261202T013800Z.csv"));
      expect(f.pulledAt.toISOString()).toBe("2026-12-02T01:38:00.000Z");
    } finally {
      delete process.env.SPONSORS_DIR;
    }
  });
});
