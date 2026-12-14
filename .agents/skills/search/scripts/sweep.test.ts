import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { board, DEFAULT_EXCLUDE, resetLimiter, type Posting } from "./ats-scan";
import { feedSlugOf, slugOf } from "./ats-discover";
import { boardName, keep, plan, sweepQueue, titleName } from "./ats-sweep";
import { inLedger, roleKey } from "./sweep-gate";
import { search, toPosting } from "./workable-search";

const tmp = () => mkdtempSync(join(tmpdir(), "sweep-test-"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLimiter();
});

describe("ats-discover slugs", () => {
  it.each([
    ["https://job-boards.greenhouse.io/acme/jobs/123", "job-boards.greenhouse.io", "acme"],
    ["https://boards.greenhouse.io/embed/job_board?for=acme&b=x", "boards.greenhouse.io", "acme"],
    ["https://jobs.ashbyhq.com/checkout.com/abc", "jobs.ashbyhq.com", "checkout.com"],
    ["https://jobs.lever.co/Acme?lever-source=x", "jobs.lever.co", "acme"],
    ["https://jobs.ashbyhq.com/api/x", "jobs.ashbyhq.com", undefined],
    ["https://apply.workable.com/j/ABC123", "apply.workable.com", undefined],
  ])("%s -> %s", (u, h, want) => expect(slugOf(u, h)).toBe(want));
  it.each([
    ["https://acme.wd3.myworkdayjobs.com/en-US/External/job/London/SWE_R1", "workday", "acme.wd3/External"],
    ["https://acme.wd3.myworkdayjobs.com/External", "workday", "acme.wd3/External"],
    ["https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/jobs", "workday", undefined],
    ["https://acme.teamtailor.com/jobs/1-swe", "teamtailor", "acme"],
    ["https://www.teamtailor.com/en/pricing", "teamtailor", undefined],
    ["https://acme.jobs.personio.de/job/1", "personio", "acme"],
    ["https://acme.bamboohr.com/careers/12", "bamboohr", "acme"],
  ] as const)("feed %s -> %s", (u, ats, want) => expect(feedSlugOf(u, ats)).toBe(want));
});

describe("ats-sweep", () => {
  const p = (title: string, location: string, posted_at?: string) => ({ title, location, posted_at }) as Posting;
  it("keeps UK engineering postings since the date, and undated ones", () => {
    expect(keep(p("Software Engineer", "London", "2026-11-30"), DEFAULT_EXCLUDE, "2026-11-01")).toBe(true);
    expect(keep(p("Software Engineer", "London"), DEFAULT_EXCLUDE, "2026-11-01")).toBe(true);
    expect(keep(p("Software Engineer", "London", "2026-10-01"), DEFAULT_EXCLUDE, "2026-11-01")).toBe(false);
    expect(keep(p("Software Engineer", "", "2026-11-30"), DEFAULT_EXCLUDE, "2026-11-01")).toBe(false);
    expect(keep(p("Sales Engineer", "London", "2026-11-30"), DEFAULT_EXCLUDE, "2026-11-01")).toBe(false);
  });
  it.each([
    ["Accurx Jobs", "Accurx"],
    ["Jobs at Bloom &amp; Wild", "Bloom & Wild"],
    ["Acme - Careers", "Acme"],
    ["Apollo Research", "Apollo Research"],
  ])("board title %s -> %s", (t, want) => expect(titleName(t)).toBe(want));
});

describe("workable-search", () => {
  it("maps a search result to a Posting", () => {
    const j = {
      id: "x1",
      title: "Senior Software Engineer",
      url: "https://jobs.workable.com/view/abc",
      locations: ["London, England, United Kingdom"],
      workplace: "hybrid",
      created: "2026-12-01T10:00:00Z",
      description: "<p>We can offer visa sponsorship.</p>",
      company: { id: "c1", title: "Acme" },
    };
    expect(toPosting(j)).toMatchObject({ company: "Acme", slug: "c1", location: "London (hybrid)", posted_at: "2026-12-01", flags: ["SPONSOR+"] });
    expect(toPosting({ ...j, externalDomain: "https://www.example-board.com" }).flags).toContain("SYNDICATED:www.example-board.com");
    expect(toPosting({ ...j, externalDomain: "example-board.com" }).flags).toContain("SYNDICATED:example-board.com");
  });
});

describe("feed readers", () => {
  const serve = (body: string, status = 200) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));
  it("reads a Teamtailor RSS feed", async () => {
    serve(`<rss><channel><item><title>Backend Engineer &amp; SRE</title><description>&lt;p&gt;Go&lt;/p&gt;</description>
      <pubDate>Wed, 02 Dec 2026 16:12:54 +0000</pubDate><link>https://acme.teamtailor.com/jobs/1</link><remoteStatus>hybrid</remoteStatus>
      <guid>g1</guid><tt:locations><tt:location><tt:city>London</tt:city><tt:country>United Kingdom</tt:country></tt:location></tt:locations></item></channel></rss>`);
    const [x] = (await board("teamtailor", "acme", "Acme"))!;
    expect(x).toMatchObject({ id: "g1", title: "Backend Engineer & SRE", location: "London (hybrid)", posted_at: "2026-12-02", text: "Go" });
  });
  it("reads a Personio XML feed", async () => {
    serve(`<workzag-jobs><position><id>7</id><office>London</office><name>Software Engineer</name>
      <jobDescriptions><jobDescription><name>About</name><value><![CDATA[<p>Hi</p>]]></value></jobDescription></jobDescriptions>
      <createdAt>2026-11-20T10:00:00+00:00</createdAt></position></workzag-jobs>`);
    const [x] = (await board("personio", "acme", "Acme"))!;
    expect(x).toMatchObject({ id: "7", url: "https://acme.jobs.personio.de/job/7", location: "London", posted_at: "2026-11-20", text: "Hi" });
  });
  it("reads a missing feed as no board", async () => {
    serve("not found", 404);
    expect(await board("teamtailor", "nope", "Acme")).toBeNull();
  });
  it("Workday: pages by the first page's total, searches every ENG word, reads UK and ambiguous locations", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const posting = (path: string, title: string, locationsText: string) => ({ externalPath: path, title, locationsText });
    const searches: { searchText: string; offset: number }[] = [];
    const fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (url.endsWith("/jobs")) {
        const b = JSON.parse(init!.body as string);
        searches.push(b);
        if (b.searchText === "") return json({ total: 500, jobPostings: [] }); // too big to list whole
        if (b.searchText === "engineer" && b.offset === 0)
          return json({
            total: 45,
            jobPostings: [posting("/job/m", "Software Engineer", "Manchester"), posting("/job/sf", "Software Engineer", "San Francisco, CA")],
          });
        // Workday's later pages report total 0.
        if (b.searchText === "engineer" && b.offset === 20) return json({ total: 0, jobPostings: [posting("/job/two", "Backend Engineer", "2 Locations")] });
        if (b.searchText === "engineer" && b.offset === 40) return json({ total: 0, jobPostings: [posting("/job/three", "Platform Engineer", "")] });
        if (b.searchText === "SRE") return json({ total: 1, jobPostings: [posting("/job/sre", "SRE", "Edinburgh")] });
        return json({ total: 0, jobPostings: [] });
      }
      const path = url.split("/External")[1];
      return json({ jobPostingInfo: { title: path, jobReqId: path, location: "London", startDate: "2026-12-01", jobDescription: "<p>x</p>" } });
    });
    vi.stubGlobal("fetch", fetch);
    const res = board("workday", "acme.wd3/External", "Acme");
    await vi.runAllTimersAsync();
    expect((await res)!.map((p) => p.id).sort()).toEqual(["/job/m", "/job/sre", "/job/three", "/job/two"]);
    expect(searches.filter((b) => b.searchText === "engineer").map((b) => b.offset)).toEqual([0, 20, 40]);
    expect(new Set(searches.map((b) => b.searchText))).toContain("technical staff");
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/job/sf"))).toBe(false);
    expect(String(fetch.mock.calls[0][0])).toContain("acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/");
  });
  it("Personio: each posting takes its own position's subcompany", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(`<workzag-jobs><position><id>1</id><subcompany>Acme UK Ltd</subcompany><office>London</office><name>Software Engineer</name></position>
        <position><id>2</id><subcompany>Acme Labs</subcompany><office>London</office><name>Software Engineer</name></position>
        <position><id>3</id><office>London</office><name>Software Engineer</name></position></workzag-jobs>`),
      ),
    );
    expect((await board("personio", "acme", "Acme"))!.map((p) => p.company)).toEqual(["Acme UK Ltd", "Acme Labs", "Acme"]);
  });
  it("Workday: lists a small tenant whole (titles without search words too), with no word searches", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/jobs")) {
        const b = JSON.parse(init!.body as string);
        expect(b.searchText).toBe("");
        return new Response(
          JSON.stringify({ total: 1, jobPostings: [{ externalPath: "/job/mts", title: "Member of Technical Staff", locationsText: "London" }] }),
        );
      }
      return new Response(JSON.stringify({ jobPostingInfo: { title: "Member of Technical Staff", jobReqId: "R1", location: "London" } }));
    });
    vi.stubGlobal("fetch", fetch);
    const res = board("workday", "small.wd1/Careers", "Small");
    await vi.runAllTimersAsync();
    expect((await res)!.map((p) => p.id)).toEqual(["R1"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("board names", () => {
  it("falls back to the slug when the board page isn't OK", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<title>Too Many Requests - Jobs</title>", { status: 404 })));
    expect(await boardName("ashby", "acme")).toBe("acme");
  });
  it("takes Teamtailor's name from the feed it just read, with no request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<rss><channel><title>Acme Robotics Jobs</title></channel></rss>")));
    await board("teamtailor", "acme-robotics", "acme-robotics");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await boardName("teamtailor", "acme-robotics")).toBe("Acme Robotics");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("takes Pinpoint/BambooHR/Workday names from the careers page title, never a generic or error page's", async () => {
    vi.useFakeTimers();
    const html = (t: string, status = 200) => new Response(`<html><head><title>${t}</title></head></html>`, { status });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(html("Careers | Acme Robotics"))
      .mockResolvedValueOnce(html("Workday"))
      .mockResolvedValueOnce(html("Acme - Page not found", 404));
    vi.stubGlobal("fetch", fetch);
    const names = Promise.all([boardName("pinpoint", "acme"), boardName("workday", "acme.wd3/External"), boardName("bamboohr", "acme")]);
    await vi.runAllTimersAsync();
    expect(await names).toEqual(["Acme Robotics", "acme.wd3/External", "acme"]);
    expect(fetch.mock.calls.map(([u]) => u)).toEqual([
      "https://acme.pinpointhq.com/",
      "https://acme.wd3.myworkdayjobs.com/External",
      "https://acme.bamboohr.com/careers",
    ]);
  });
});

describe("ats-sweep queue", () => {
  const sweep = (ats: Posting["ats"], slugs: string[], waitMs?: number) => {
    const recs: Record<string, unknown>[] = [];
    const run = sweepQueue(
      ats,
      slugs.map((s) => [s, s]),
      { exclude: DEFAULT_EXCLUDE, since: "2026-01-01", onBoard: (r) => recs.push(r), onPosting: () => {}, waitMs },
    );
    return { recs, run };
  };
  it("records one failing board unavailable at once; waits out a feed provider only once several boards fail in a row", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn();
    for (let i = 0; i < 15; i++) fetch.mockResolvedValueOnce(new Response("", { status: 503 })); // 5 tries x 3 boards
    fetch.mockResolvedValue(new Response(JSON.stringify({ result: [] })));
    vi.stubGlobal("fetch", fetch);
    const { recs, run } = sweep("bamboohr", ["f1", "f2", "f3"], 1000);
    await vi.runAllTimersAsync();
    await run;
    // f1, f2: their host isn't down, so no wait; f3 makes three in a row: the provider is waited out and f3 reread.
    expect(recs.map((r) => r.status)).toEqual(["unavailable", "unavailable", "hit"]);
    expect(fetch).toHaveBeenCalledTimes(16);
  });
  it("on a Retry-After past the cap, records the rest of that host's queue unavailable without requests or waiting", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "30000" } }));
    vi.stubGlobal("fetch", fetch);
    const { recs, run } = sweep("ashby", ["a", "b", "c"]);
    await run; // real timers: a 10-minute wait would time the test out
    expect(recs.map((r) => r.status)).toEqual(["unavailable", "unavailable", "unavailable"]);
    expect(String(recs[0].why)).toContain("Retry-After 500 min");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("ats-sweep plan", () => {
  it("rereads unavailable and error boards, reports unknown ATSs, keeps the slug's case, and matches case-insensitively", () => {
    const d = tmp();
    writeFileSync(
      join(d, "boards.jsonl"),
      [
        '{"ats":"greenhouse","slug":"hit","status":"hit"}',
        '{"ats":"greenhouse","slug":"miss","status":"miss"}',
        '{"ats":"ashby","slug":"err","status":"error"}',
        '{"ats":"ashby","slug":"down","status":"unavailable"}',
      ].join("\n"),
    );
    writeFileSync(
      join(d, "in.txt"),
      [
        "hit|greenhouse:hit",
        "Typo|greenhose:acme",
        "Miss|greenhouse:Miss",
        "err|ashby:err",
        "down|ashby:down",
        "acme.wd3/External|workday:acme.wd3/External",
        "Acme Corp|workday:ACME.wd3/external",
      ].join("\n"),
    );
    const { total, done, queues, bad } = plan([join(d, "in.txt")], join(d, "boards.jsonl"));
    expect([total, done]).toEqual([5, 2]);
    expect(bad).toEqual(["Typo|greenhose:acme"]);
    expect(queues.has("greenhose" as Posting["ats"])).toBe(false);
    expect(queues.get("ashby")).toEqual([
      ["err", "err"],
      ["down", "down"],
    ]);
    expect(queues.get("workday")).toEqual([["acme.wd3/External", "Acme Corp"]]);
  });
});

describe("sweep-gate roleKey", () => {
  it("uses the whole normalised company name", () => {
    expect(roleKey("Global Relay", "SWE")).not.toBe(roleKey("Global Payments", "SWE"));
    expect(roleKey("Acme Ltd", "Senior SWE")).toBe(roleKey("ACME Limited", "Senior SWE"));
    expect(roleKey("Acme", "SWE")).not.toBe(roleKey("Acme", "Senior SWE"));
  });
});

describe("sweep-gate ledger match", () => {
  const job = { id: "l1", url: "https://apply.workable.com/acme/j/ABC/", company: "Acme", role: "Software Engineer", posted_at: "2026-11-20" };
  const post = (url: string, posted_at?: string) => ({ company: "Acme Ltd", title: "Software Engineer", url, posted_at }) as Posting;
  const seen = inLedger([job]);
  it("matches the same role from another source with the same or a missing date", () => {
    expect(seen(post("https://jobs.workable.com/view/xyz", "2026-11-20"), "a")).toBe(true);
    expect(seen(post("https://jobs.workable.com/view/xyz"), "a")).toBe(true);
  });
  it("keeps a new opening with the same generic title", () => {
    expect(seen(post("https://apply.workable.com/acme/j/DEF/", "2026-12-01"), "b")).toBe(false); // same source, new URL
    expect(seen(post("https://jobs.workable.com/view/new", "2026-12-01"), "c")).toBe(false); // other source, other date
  });
  it("matches by URL or id", () => {
    expect(seen(post("https://apply.workable.com/acme/j/ABC"), "z")).toBe(true);
    expect(seen(post("https://x/y"), "l1")).toBe(true);
  });
});

describe("workable-search", () => {
  it("writes kept postings as it goes and reports a failing query as a gap", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const job = {
      id: "j1",
      title: "Software Engineer",
      url: "u",
      locations: ["London, England, United Kingdom"],
      created: "2026-12-01",
      company: { id: "c", title: "Acme" },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async (u: URL) =>
          u.searchParams.get("query") === "bad" ? new Response("", { status: 500 }) : new Response(JSON.stringify({ totalSize: 1, jobs: [job] })),
        ),
    );
    const out = join(tmp(), "out.jsonl");
    const res = search(out, "2026-11-01", DEFAULT_EXCLUDE, ["bad", "engineer"]);
    await vi.runAllTimersAsync();
    const r = await res;
    expect([r.kept, r.gaps.length]).toEqual([1, 1]);
    expect(r.gaps[0]).toContain('"bad"');
    expect(
      readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).id),
    ).toEqual(["j1"]);
  });
  it("gives a query up at once when told to come back hours later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "86400" } }));
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers();
    const res = search(join(tmp(), "out.jsonl"), "2026-11-01", DEFAULT_EXCLUDE, ["engineer"]);
    await vi.runAllTimersAsync();
    const r = await res;
    expect(r.gaps[0]).toMatch(/1440 min/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
