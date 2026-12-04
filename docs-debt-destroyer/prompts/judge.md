You are reviewing prose in this repository: {{where}}.

{{item}}

Decide whether this text earns its place. Ask three questions:

1. Non-obvious: would a competent engineer reading the surrounding code NOT already know what it says?
2. Hard to rediscover: would finding it in the code, types, tests, config, scripts or git history take real effort (more than a couple of minutes)?
3. States a why: a reason, a constraint, a rejected alternative, or observed behaviour (an incident, a measured result, how an external API actually behaves) that the code itself cannot show. Code shows what it does and how; it rarely shows why.

Search the repo up to 3 times (Grep, Glob, Read, git log) to check. Other prose (markdown files, comments) does not count as a place to rediscover something: it is what is under review.

Restating what the code does, naming what a function does, section dividers, and summaries of nearby code fail all three.

Answer "delete" if all three fail, otherwise "keep". {{summarize}}

Reply with JSON only: {"verdict": "keep" | "delete" | "summarize", "summary": string | null, "why": "<= 20 words"}
