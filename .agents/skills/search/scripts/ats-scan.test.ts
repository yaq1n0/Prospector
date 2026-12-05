import { afterEach, describe, expect, it, vi } from "vitest";
import { board, BoardUnavailable, DEFAULT_EXCLUDE, dedupe, ENG, type Posting } from "./ats-scan";

describe("title filters", () => {
  it.each([
    "Member of Technical Staff",
    "MTS, Applied AI",
    "Software Craftsperson",
    "Full-Stack (TypeScript)",
    "SRE",
    "Penetration Tester",
    "Backend Developer",
  ])("keeps %s", (t) => expect(ENG.test(t) && !DEFAULT_EXCLUDE.test(t)).toBe(true));
  it.each([
    "Software Account Executive",
    "Growth Hacker",
    "Full Stack Marketer",
    "Business Dev Manager",
    "Head of Dev Rel",
    "Clinical Technologist",
    "Talent Partner, Software",
  ])("doesn't take %s for engineering", (t) => expect(ENG.test(t)).toBe(false));
  it.each(["Network Security Engineer"])("spares %s", (t) => expect(DEFAULT_EXCLUDE.test(t)).toBe(false));
  it.each(["Sales Engineer", "Solutions Engineer", "IT Support Engineer", "Network Engineer"])("drops %s", (t) => expect(DEFAULT_EXCLUDE.test(t)).toBe(true));
});

const p = (id: string, title: string, location: string, text = "same body", posted_at?: string): Posting => ({
  company: "Acme",
  ats: "greenhouse",
  slug: "acme",
  id,
  title,
  url: `https://x/${id}`,
  location,
  rawLocation: location,
  posted_at,
  text,
  flags: [],
});

describe("dedupe", () => {
  it("merges one role listed per country, keeping the earliest date", () => {
    const out = dedupe([
      p("1", "SWE", "London", "same body", "2026-11-02"),
      p("2", "SWE", "", "same body", "2026-11-01"),
      p("3", "SWE", "UK remote", "other body"),
    ]);
    expect(out.map((x) => [x.id, x.location, x.posted_at])).toEqual([
      ["1", "London", "2026-11-01"],
      ["3", "UK remote", undefined],
    ]);
  });
  it("keeps postings without text (they can't be compared)", () => {
    expect(dedupe([p("1", "SWE", "London", ""), p("2", "SWE", "London", "")])).toHaveLength(2);
  });
  it("keeps the UK requisition's id and url when a foreign one comes first", () => {
    const [x] = dedupe([p("us", "SWE", ""), p("uk", "SWE", "London")]);
    expect([x.id, x.url, x.location]).toEqual(["uk", "https://x/uk", "London"]);
  });
});

describe("rate limits", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("retries a 429 and succeeds", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = board("greenhouse", "retry-ok", "Acme");
    await vi.runAllTimersAsync();
    expect(await res).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("honours a Retry-After longer than the backoff", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503, headers: { "retry-after": "30" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = board("greenhouse", "retry-after-30", "Acme");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await res).toEqual([]);
  });
  it("gives up at once on a Retry-After beyond the cap, and on later calls to that host", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "82853" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(board("lever-eu", "a", "Acme")).rejects.toBeInstanceOf(BoardUnavailable);
    await expect(board("lever-eu", "b", "Acme")).rejects.toBeInstanceOf(BoardUnavailable);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("throws BoardUnavailable (not a miss) when the host keeps refusing", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("", { status: 429 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = board("ashby", "always-429", "Acme").catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await res).toBeInstanceOf(BoardUnavailable);
  });
  it("follows Workable's nextPage token past the first 10 results", async () => {
    vi.useFakeTimers();
    const job = (c: string) => ({ shortcode: c, title: "SWE", locations: [{ city: "London", country: "United Kingdom" }] });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 2, results: [job("A")], nextPage: "t1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 2, results: [job("B")] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const res = board("workable", "paged", "Acme");
    await vi.runAllTimersAsync();
    expect((await res)?.map((p) => p.id)).toEqual(["A", "B"]);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token: "t1" });
  });
  it("reads a 404 as no board", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    expect(await board("lever", "nope", "Acme")).toBeNull();
  });
});
