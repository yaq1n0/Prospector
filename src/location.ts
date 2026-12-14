// Reduce an ATS location list to the UK-relevant parts (UK cities / UK remote,
// plus hybrid or on-site), e.g. "UK; Portugal; Ireland; Remote" -> "UK remote",
// "In-Office; London, United Kingdom" -> "London (on-site)". Returns "" when nothing is UK-relevant;
// a bare "Remote" with no country at all gives "Remote (location unstated)", since it may include the UK.

export const UK_CITIES = [
  "London",
  "Cambridge",
  "Oxford",
  "Manchester",
  "Edinburgh",
  "Glasgow",
  "Bristol",
  "Leeds",
  "Birmingham",
  "Cardiff",
  "Belfast",
  "Reading",
  "Brighton",
  "Newcastle",
  "Sheffield",
  "Nottingham",
  "Liverpool",
  "Bath",
  "Canterbury",
  "Guildford",
  "Milton Keynes",
  "Southampton",
  "Exeter",
  "York",
  "Aberdeen",
  "Dundee",
  "Leicester",
  "Coventry",
];
const CITY = new RegExp(`(?<!new\\s)\\b(${UK_CITIES.join("|")})\\b`, "gi"); // not "New York"
const UK_COUNTRY = /\b(uk|u\.k\.|united kingdom|england|scotland|wales|northern ireland|great britain|gb)\b/i;
/** A qualifier that makes a UK city name foreign: "Cambridge, MA", "Manchester, New Hampshire", "London, Ontario". */
const FOREIGN = new RegExp(
  `\\b(usa?|united states|canada|australia|ontario|new south wales|victoria|${[
    "alabama",
    "alaska",
    "arizona",
    "arkansas",
    "california",
    "colorado",
    "connecticut",
    "delaware",
    "florida",
    "georgia",
    "hawaii",
    "idaho",
    "illinois",
    "indiana",
    "iowa",
    "kansas",
    "kentucky",
    "louisiana",
    "maine",
    "maryland",
    "massachusetts",
    "michigan",
    "minnesota",
    "mississippi",
    "missouri",
    "montana",
    "nebraska",
    "nevada",
    "new hampshire",
    "new jersey",
    "new mexico",
    "north carolina",
    "north dakota",
    "ohio",
    "oklahoma",
    "oregon",
    "pennsylvania",
    "rhode island",
    "south carolina",
    "south dakota",
    "tennessee",
    "texas",
    "utah",
    "vermont",
    "virginia",
    "washington",
    "west virginia",
    "wisconsin",
    "wyoming",
  ].join("|")})\\b`,
  "i",
);
/** US state / Canadian province codes (case-sensitive), as in "Cambridge, MA" or "Birmingham AL". */
const STATE_CODES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|ON|BC|QC|NS";
const STATE = new RegExp(`^(${STATE_CODES})$`);
const STATE_SUFFIX = new RegExp(`\\s(${STATE_CODES})$`);
const EUROPE = /\b(emea|europe)\b/i;

type Mode = "remote" | "hybrid" | "on-site";
function modeOf(s: string): Mode | undefined {
  if (/hybrid/i.test(s)) return "hybrid";
  if (/in[-_ ]?office|on[-_ ]?site|office[-_ ]based/i.test(s)) return "on-site";
  if (/remote/i.test(s)) return "remote";
}

/**
 * @param parts raw location strings from the ATS (city lists, "Remote - UK", "Hybrid", ...)
 * @param workplace the ATS's workplace type if it has one (remote/hybrid/onsite), which wins over guesses from `parts`
 */
export function relevantLocation(parts: (string | null | undefined)[], workplace?: string | null): string {
  const cities: string[] = [];
  const modes = new Set<Mode>();
  let ukCountry = false,
    ukRemote = false,
    bareRemote = false,
    euroRemote = false,
    elsewhere = false,
    anywhere = false; // "Anywhere"/"Worldwide"/"Global": only ever feeds "Remote (location unstated)" // a location that isn't a UK place, a work mode or a bare remote

  for (const part of parts.flatMap((p) => (p ?? "").split(";"))) {
    // "UK / US remote", "Remote - US/UK": remote and the UK in one location string means UK remote.
    if (/remote/i.test(part) && UK_COUNTRY.test(part)) ukRemote = true;
    const tokens = part
      .split(/,|\/|\s+or\s+|\s+and\s+/i)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const [i, token] of tokens.entries()) {
      const next = tokens[i + 1] ?? "";
      // Only a city can be foreign-qualified; a UK country name ("UK") never is.
      const foreign = FOREIGN.test(token) || FOREIGN.test(next) || STATE.test(next) || STATE_SUFFIX.test(token);
      const found = foreign ? [] : [...token.matchAll(CITY)].map((m) => m[1]);
      for (const c of found) {
        const name = UK_CITIES.find((u) => u.toLowerCase() === c.toLowerCase())!;
        if (!cities.includes(name)) cities.push(name);
      }
      const uk = UK_COUNTRY.test(token);
      if (uk && !found.length) ukCountry = true;
      if (/^(anywhere|worldwide|global(ly)?)$/i.test(token)) {
        anywhere = true;
        continue;
      }
      const mode = modeOf(token);
      if (!found.length && !uk && !mode) elsewhere = true;
      if (mode === "remote") {
        if (uk || found.length) ukRemote = true;
        else if (EUROPE.test(token)) euroRemote = true;
        else if (!token.replace(/remote|[\s\-–()|:]/gi, ""))
          bareRemote = true; // "Remote", not "Remote - US"
        else elsewhere = true;
      } else if (mode) modes.add(mode);
    }
  }
  const wp = workplace ? modeOf(workplace.replace(/onsite/i, "on-site")) : undefined;
  if (wp === "remote") bareRemote = true;
  else if (wp) {
    modes.clear();
    modes.add(wp);
  }

  const hasUk = cities.length > 0 || ukCountry || ukRemote;
  const remote = ukRemote || (bareRemote && hasUk);
  const mode = modes.has("hybrid") ? "hybrid" : modes.has("on-site") ? "on-site" : undefined;
  const out: string[] = [];
  const place = cities.length ? cities.join(", ") : ukCountry && !remote ? "UK" : "";
  // Fully remote per the ATS: the office city is just where the company is.
  if (place && !(wp === "remote" && remote)) out.push(mode ? `${place} (${mode})` : place);
  if (remote) out.push("UK remote");
  if (!hasUk && euroRemote) out.push(/emea/i.test(parts.join(" ")) ? "EMEA remote" : "Europe remote");
  // Only "Remote" (or "Anywhere") and no country at all: it may include the UK, so keep it for a human to read.
  else if (!hasUk && (bareRemote || anywhere) && !elsewhere) out.push("Remote (location unstated)");
  return out.join("; ");
}
