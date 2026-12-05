import { describe, expect, it } from "vitest";
import { relevantLocation as r } from "./location";

describe("relevantLocation", () => {
  it.each([
    [["UK; Portugal; Ireland; Remote; Remote"], undefined, "UK remote"],
    [["United Kingdom; Dublin; Spain; United States; New York; Remote"], undefined, "UK remote"],
    [["In-Office; London, United Kingdom"], undefined, "London (on-site)"],
    [["Cardiff, London or Remote (UK)"], undefined, "Cardiff, London; UK remote"],
    [["Remote - UK"], undefined, "UK remote"],
    [["UK Remote; Remote"], undefined, "UK remote"],
    [["London; United Kingdom Locations"], undefined, "London"],
    [["New York, San Francisco, Munich or London"], "Hybrid", "London (hybrid)"],
    [["United Kingdom - London Office", "United Kingdom - London Local"], "Hybrid", "London (hybrid)"],
    [["Edinburgh", "London"], "OnSite", "Edinburgh, London (on-site)"],
    [["London (UK)"], "Remote", "UK remote"],
    [["London", "London"], "hybrid", "London (hybrid)"],
    [["Cambridge, MA", "Boston"], undefined, ""],
    [["Cambridge", "United Kingdom"], undefined, "Cambridge"],
    [["Remote - US", "Berlin"], undefined, ""],
    [["Remote; New York"], undefined, ""],
    [["Remote - EMEA"], undefined, "EMEA remote"],
    [["Hybrid", "London"], undefined, "London (hybrid)"],
    [["UK / US remote"], undefined, "UK remote"],
    [["Remote - US/UK"], undefined, "UK remote"],
    [["Remote: US, UK"], undefined, "UK remote"],
    [["Manchester, New Hampshire", "Birmingham, Alabama", "Reading, Pennsylvania", "Newcastle, Australia"], undefined, ""],
    [["Birmingham AL"], undefined, ""],
    [["London HQ"], undefined, "London"],
    [["London, EU"], undefined, "London"],
    [["London, United Kingdom"], "on_site", "London (on-site)"],
    [["Remote"], undefined, "Remote (location unstated)"],
    [["Anywhere"], undefined, "Remote (location unstated)"],
    [[], "remote", "Remote (location unstated)"],
    [["Remote; Remote"], undefined, "Remote (location unstated)"],
    [["Berlin"], "remote", ""],
    [["Remote", "Paris"], undefined, ""],
    [["London", "Global"], undefined, "London"],
    [["London; Worldwide"], undefined, "London"],
    [["UK", "Anywhere"], undefined, "UK"],
  ] as const)("%j %s -> %s", (parts, wp, want) => {
    expect(r([...parts], wp)).toBe(want);
  });
});
