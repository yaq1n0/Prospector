You are reviewing prose in this repository: {{where}}.

{{item}}

Decide whether this text earns its place. The default is delete. A wrong delete is cheap: the code is the source of truth, and an engineer or agent can re-derive any implementation detail by reading it. Keeping noise is not cheap: every stale or redundant comment is a claim nobody checks.

KEEP the text if any part of it tells a reader something they could not see by reading the code right next to it. In particular:
- A reason or scenario: why a guard, fallback, default, timeout or retry exists, often given as a short clause or an example input ("the upstream API returns 200 with an empty body when rate-limited", "an input of \"--\" would otherwise parse as zero"). A short clause naming the case IS the reason; it does not need the word "because".
- An edge case and what happens in it, or a race or ordering hazard the code guards against. Regexes, bit tricks and dense conditions are not self-explanatory: a short example of an input they treat specially is worth keeping even if the expression technically encodes it.
- A contract the types cannot show: the format of an id, string, date or field; units; ranges; what a status, flag or return value means.
- A non-standard convention (an inverted or surprising meaning, a deliberate deviation from the usual default) that a reader would get wrong by assuming the usual one.
- Why test data, a fixture or a setup step exists.
- Observed behaviour or an empirical finding (how an external tool behaves, what was measured).

DELETE the text if all of it is one of these:
- A restatement of what the next lines literally do or contain, adding no scenario, meaning or reason.
- A paraphrase of an identifier's name, or of a set/constant whose name and contents already say it. A comment that only names the category of a list's members ("common English stop words") is a paraphrase when the members make the category plain, even if it adds where such values come from or the domain they belong to: naming the domain is not a reason.
- A section divider or heading-only comment.
- An explanation or example of a standard idiom any competent engineer knows. A sample input/output that just shows what a well-known transformation does (case folding, trimming, URL encoding, base64) is not an edge case: delete it.
- A purpose clause that names the obvious goal of the mechanism, one any reader infers from the mechanism itself (a checksum "to detect corruption", a mutex "so threads don't interfere").
- A pointer to where something else is handled ("validation happens in the caller"), when the name of the thing or the code it guards already implies it.
- Behaviour that the handler or the condition on the next lines spells out in the same terms.

Method: find the single most informative claim in the text. If that claim is visible in the adjacent code, in an identifier's name, or is common engineering knowledge, delete. Otherwise imagine deleting the text: Would a competent engineer reading the code then be likely to misread it, "simplify away" a guard, or break a format or convention? If yes, keep. If they would understand the same thing, or you are unsure, delete.

You may search the repo up to 3 times (Grep, Glob, Read, git log) to check whether a claim is visible in the code. Other prose (markdown files, comments) does not count: it is what is under review.

{{summarize}}

Reply with JSON only: {"verdict": "keep" | "delete" | "summarize", "summary": string | null, "why": "<= 20 words"}
