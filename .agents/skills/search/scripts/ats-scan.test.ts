import { afterEach, describe, expect, it, vi } from "vitest";
import { board, BoardUnavailable, DEFAULT_EXCLUDE, dedupe, elsewhere, ENG, resetLimiter, retryAfterS, type Posting } from "./ats-scan";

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

describe("elsewhere", () => {
  it.each(["San Francisco, CA", "Berlin, Germany", "USA", "Dublin, Ireland"])("skips %s", (l) => expect(elsewhere(l)).toBe(true));
  it.each(["Manchester", "Edinburgh", "2 Locations", "", "London, UK", "Remote - EMEA", "Belfast", "Northern Ireland", "Belfast, Northern Ireland"])(
    "reads %s",
    (l) => expect(elsewhere(l)).toBe(false),
  );
});

describe("dedupe", () => {
  it("merges one role listed per country, keeping the earliest UK date", () => {
    const out = dedupe([
      p("1", "SWE", "London", "same body", "2026-11-02"),
      p("2", "SWE", "", "same body", "2026-11-01"),
      p("4", "SWE", "Manchester", "same body", "2026-11-03"),
      p("3", "SWE", "UK remote", "other body"),
    ]);
    expect(out.map((x) => [x.id, x.location, x.posted_at])).toEqual([
      ["1", "London; Manchester", "2026-11-02"],
      ["3", "UK remote", undefined],
    ]);
  });
  it("gives a UK re-post its own date, not an older foreign copy's", () => {
    const [x] = dedupe([p("us", "SWE", "", "same body", "2026-01-10"), p("uk", "SWE", "London", "same body", "2026-11-20")]);
    expect([x.id, x.posted_at]).toEqual(["uk", "2026-11-20"]);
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
    resetLimiter();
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
      .mockResolvedValueOnce(new Response(JSON.stringify({ name: "Acme", jobs: [] }), { status: 200 })) // empty widget: fall back to v3
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 2, results: [job("A")], nextPage: "t1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 2, results: [job("B")] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const res = board("workable", "paged", "Acme");
    await vi.runAllTimersAsync();
    expect((await res)?.map((p) => p.id)).toEqual(["A", "B"]);
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ token: "t1" });
  });
  it("uses Workable's widget when it lists jobs (descriptions included, no v3 call)", async () => {
    vi.useFakeTimers();
    const widget = {
      name: "Acme",
      jobs: [
        {
          shortcode: "W1",
          title: "SWE",
          published_on: "2026-12-01",
          locations: [{ city: "London", country: "United Kingdom", hidden: false }],
          description: "<p>Build &amp; ship</p>",
        },
      ],
    };
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(widget), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const res = board("workable", "widget-ok", "Acme");
    await vi.runAllTimersAsync();
    expect((await res)?.map((p) => [p.id, p.url, p.location, p.posted_at, p.text])).toEqual([
      ["W1", "https://apply.workable.com/widget-ok/j/W1/", "London", "2026-12-01", "Build & ship"],
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("treats a body cut off mid-read as a host failure, not a missing board", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = new Response(new ReadableStream({ start: (c) => c.error(new Error("terminated")) }), { status: 200 });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    // A host no other test uses: the limiter and the down list are per host and shared across tests.
    const res = board("pinpoint", "cut-off", "Acme");
    await vi.runAllTimersAsync();
    expect(await res).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("with a prefilter, reads Greenhouse detail only for postings that pass it", async () => {
    vi.useFakeTimers();
    const list = {
      jobs: [
        { id: 1, title: "Software Engineer", absolute_url: "u1", location: { name: "Hybrid" }, first_published: "2026-11-20T00:00:00Z" },
        { id: 2, title: "Account Executive", absolute_url: "u2", location: { name: "London" }, first_published: "2026-11-20T00:00:00Z" },
        { id: 3, title: "Software Engineer", absolute_url: "u3", location: { name: "San Francisco, CA" }, first_published: "2026-11-20T00:00:00Z" },
      ],
    };
    const detail = { id: 1, location: { name: "Hybrid" }, offices: [{ name: "London" }], content: "&lt;p&gt;Hello&lt;/p&gt;" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(list), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(detail), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const res = board("greenhouse", "pre", "Acme", (t) => ENG.test(t));
    await vi.runAllTimersAsync();
    const out = (await res)!;
    expect(fetch).toHaveBeenCalledTimes(2); // list + one detail: not the sales role, not the US one
    expect(out.find((p) => p.id === "1")).toMatchObject({ location: "London (hybrid)", text: "Hello" });
  });
  it("reads a 403 (WAF/bot block) as unavailable, not a miss, without retrying", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const e = await board("pinpoint", "blocked", "Acme").catch((x) => x);
    expect(e).toBeInstanceOf(BoardUnavailable);
    expect([e.blocked, e.later, e.host]).toEqual([true, true, "blocked.pinpointhq.com"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reads a bot-check page served with 200 as unavailable, and a Pinpoint marketing page as no board", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html><head><title>Just a moment...</title>", { status: 200 })));
    await expect(board("pinpoint", "challenged", "Acme")).rejects.toBeInstanceOf(BoardUnavailable);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html><title>Pinpoint</title></html>", { status: 200 })));
    const res = board("pinpoint", "marketing-page", "Acme");
    await vi.runAllTimersAsync();
    expect(await res).toBeNull();
  });
  it("reads a Cloudflare challenge served as 429 as a block, and after several boards stops asking the provider", async () => {
    const challenge = () => new Response("<html>challenge</html>", { status: 429, headers: { "cf-mitigated": "challenge" } });
    const fetch = vi.fn().mockImplementation(async () => challenge());
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers();
    for (const slug of ["a.wd1/s", "b.wd3/s", "c.wd5/s"]) {
      const res = board("workday", slug, "Acme").catch((x) => x);
      await vi.runAllTimersAsync();
      const e = await res;
      expect([e instanceof BoardUnavailable, e.blocked, e.later]).toEqual([true, true, true]);
    }
    expect(fetch).toHaveBeenCalledTimes(3); // no backoff retries
    const e = await board("workday", "d.wd1/s", "Acme").catch((x) => x);
    expect([e.later, e.down]).toEqual([true, true]);
    expect(fetch).toHaveBeenCalledTimes(3); // provider down: no request
  });
  it("keeps reading Workable widgets after v3 is refused for hours, without asking v3 again", async () => {
    vi.useFakeTimers();
    const widget = (jobs: unknown[]) => new Response(JSON.stringify({ name: "Acme", jobs }), { status: 200 });
    const job = { shortcode: "AB1", title: "Software Engineer", country: "United Kingdom", city: "London", description: "<p>Hi</p>" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(widget([])) // a: empty widget -> v3
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "86400" } }))
      .mockResolvedValueOnce(widget([job])) // b: widget lists jobs
      .mockResolvedValueOnce(widget([])); // c: empty widget, v3 already refused
    vi.stubGlobal("fetch", fetch);
    const a = board("workable", "a", "A").catch((x) => x);
    await vi.runAllTimersAsync();
    expect((await a).later).toBe(true);
    const b = board("workable", "b", "B");
    await vi.runAllTimersAsync();
    expect((await b)?.map((p) => p.title)).toEqual(["Software Engineer"]);
    const c = board("workable", "c", "C").catch((x) => x);
    await vi.runAllTimersAsync();
    expect((await c).later).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4); // no second v3 call
  });
  it("retries a feed (XML) host's 503 with the same backoff as JSON", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("<rss><channel><title>Acme</title></channel></rss>", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const res = board("teamtailor", "flaky", "Acme");
    await vi.runAllTimersAsync();
    expect(await res).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("never sends a request for an unknown ATS", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(board("greenhose" as Posting["ats"], "acme", "Acme")).rejects.toThrow(/unknown ATS/);
    await expect(board("Greenhouse" as Posting["ats"], "acme", "Acme")).rejects.toThrow(/unknown ATS/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("spaces concurrent callers on one provider (per-company subdomains share it)", async () => {
    vi.useFakeTimers();
    const at: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        at.push(Date.now());
        return new Response(JSON.stringify({ data: [] }));
      }),
    );
    const all = Promise.all(["a", "b", "c"].map((s) => board("pinpoint", s, s)));
    await vi.runAllTimersAsync();
    await all;
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(1100);
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(1100);
  });
  it("doesn't mark a host down for one failing URL; a provider-wide long Retry-After stops every company", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn();
    for (let i = 0; i < 5; i++) fetch.mockResolvedValueOnce(new Response("", { status: 502 }));
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ jobs: [] })));
    vi.stubGlobal("fetch", fetch);
    const bad = board("greenhouse", "broken", "Acme").catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await bad).toMatchObject({ down: false });
    const ok = board("greenhouse", "fine", "Acme");
    await vi.runAllTimersAsync();
    expect(await ok).toEqual([]);
    fetch.mockReset().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "7200" } }));
    await expect(board("teamtailor", "one", "One")).rejects.toMatchObject({ down: true });
    await expect(board("teamtailor", "two", "Two")).rejects.toBeInstanceOf(BoardUnavailable);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reads Retry-After as seconds or an HTTP date", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    expect(retryAfterS("120", now)).toBe(120);
    expect(retryAfterS("Sun, 06 Dec 2026 12:00:00 GMT", now)).toBe(7200);
    expect(retryAfterS(null, now)).toBeNaN();
  });
  it("gives up at once on a Retry-After date hours away", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": new Date(Date.now() + 3 * 3600_000).toUTCString() } }));
    vi.stubGlobal("fetch", fetch);
    await expect(board("ashby", "dated", "Acme")).rejects.toMatchObject({ later: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reads a big-four 200 non-JSON body as unavailable (they 404 a missing board), not a miss", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("<html>maintenance</html>")),
    );
    const res = board("lever", "html", "Acme").catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await res).toBeInstanceOf(BoardUnavailable);
  });
  it("reads a 404 as no board", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    expect(await board("lever", "nope", "Acme")).toBeNull();
  });
});
