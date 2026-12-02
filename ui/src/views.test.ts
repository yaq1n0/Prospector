import { describe, expect, it } from "vitest";
import type { Job } from "../../src/types";
import { groupJobs, matches, sortJobs, viewDef, weekOf } from "./views";

const job = (p: Partial<Job>): Job => ({
  id: p.company ?? "x",
  company: "Co",
  role: "Eng",
  url: "u",
  source: "t",
  found_at: "2026-11-01T00:00:00Z",
  status: "suggested",
  history: [],
  ...p,
});
const now = Date.parse("2026-12-02T12:00:00Z"); // a Wednesday

describe("views", () => {
  it("weekOf returns the Monday", () => {
    expect(weekOf("2026-12-02")).toBe("2026-11-30");
    expect(weekOf("2026-11-30T09:00:00Z")).toBe("2026-11-30");
    expect(weekOf("2026-11-29")).toBe("2026-11-23");
  });
  it("groups by posting week, newest first, undated last", () => {
    const g = groupJobs(
      [
        job({ company: "A" }),
        job({ company: "B", posted_at: "2026-11-20" }),
        job({ company: "D", posted_at: "2025-11-20" }),
        job({ company: "C", posted_at: "2026-12-01" }),
      ],
      "week",
      now,
    );
    expect(g.map((x) => x.label)).toEqual(["This week", "Week of 16 Nov", "Week of 17 Nov 2025", "No posting date"]);
  });
  it("groups by status in workflow order and drops empty groups", () => {
    const g = groupJobs([job({ company: "A", status: "skipped" }), job({ company: "B", status: "applied" })], "status", now);
    expect(g.map((x) => x.key)).toEqual(["applied", "skipped"]);
  });
  it("sorts by fit, then company", () => {
    const s = sortJobs(
      [
        job({ company: "B", fit: { score: 70, why: "" } }),
        job({ company: "A", fit: { score: 70, why: "" } }),
        job({ company: "C", fit: { score: 90, why: "" } }),
      ],
      "fit",
      now,
    );
    expect(s.map((j) => j.company)).toEqual(["C", "A", "B"]);
  });
  it("triage shows suggested only; matches needs every term", () => {
    expect(viewDef("triage").match(job({ status: "applied" }), () => true)).toBe(false);
    expect(matches("Acme Platform Engineer", "acme eng")).toBe(true);
    expect(matches("Acme Platform Engineer", "acme data")).toBe(false);
  });
});
