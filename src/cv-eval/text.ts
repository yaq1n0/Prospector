// JSON Resume -> the markdown a screener reads, and the list of removable elements used by `cv-eval ablate`.
// Only the common JSON Resume sections are rendered; unknown keys are ignored.

/* oxlint-disable typescript/no-explicit-any -- JSON Resume is loosely typed and user-supplied */
export type Resume = Record<string, any>;

const join = (parts: unknown[], sep: string) => parts.filter((p) => typeof p === "string" && p.trim()).join(sep);
const dates = (o: Resume) => join([o.startDate, o.endDate ?? (o.startDate ? "Present" : undefined)], " - ");
const paren = (s: string) => (s ? ` (${s})` : "");
const list = (xs: unknown) => (Array.isArray(xs) ? xs.filter((x) => typeof x === "string" && x.trim()) : []);

export function cvToMarkdown(cv: Resume): string {
  const out: string[] = [];
  const b = cv.basics ?? {};
  if (b.name) out.push(`# ${b.name}`);
  if (b.label) out.push(b.label);
  const loc = b.location ?? {};
  const contact = join([b.email, b.phone, b.url, ...(b.profiles ?? []).map((p: Resume) => p.url ?? join([p.network, p.username], ": "))], " · ");
  if (contact) out.push(contact);
  const place = join([loc.city, loc.region, loc.countryCode], ", ");
  if (place) out.push(place);
  if (b.summary) out.push("", b.summary);

  const roles = (title: string, items: Resume[], org: (w: Resume) => string, role: (w: Resume) => string) => {
    if (!items?.length) return;
    out.push("", `## ${title}`);
    for (const w of items) {
      out.push("", `### ${org(w)}${paren(dates(w))}`);
      if (role(w)) out.push(role(w));
      if (w.summary) out.push(w.summary);
      for (const h of list(w.highlights)) out.push(`- ${h}`);
    }
  };
  roles(
    "Experience",
    cv.work,
    (w) => w.name ?? w.company ?? "",
    (w) => w.position ?? "",
  );
  roles(
    "Volunteering",
    cv.volunteer,
    (w) => w.organization ?? "",
    (w) => w.position ?? "",
  );

  if (cv.education?.length) {
    out.push("", "## Education");
    for (const e of cv.education) {
      out.push("", `### ${e.institution ?? ""}${paren(dates(e))}`);
      const degree = join([e.studyType, e.area], ", ");
      if (degree) out.push(join([degree, e.score ? `Grade: ${e.score}` : undefined], " · "));
      if (list(e.courses).length) out.push(`Courses: ${list(e.courses).join(", ")}`);
    }
  }
  if (cv.projects?.length) {
    out.push("", "## Projects");
    for (const p of cv.projects) {
      out.push("", `### ${p.name ?? ""}`);
      if (p.description) out.push(p.description);
      for (const h of list(p.highlights)) out.push(`- ${h}`);
      if (list(p.keywords).length) out.push(list(p.keywords).join(" • "));
    }
  }
  const simple = (title: string, items: Resume[], line: (x: Resume) => string) => {
    if (!items?.length) return;
    out.push("", `## ${title}`);
    for (const x of items) out.push(`- ${line(x)}`);
  };
  simple("Certificates", cv.certificates, (c) => join([c.name, c.issuer, c.date], " · "));
  simple("Awards", cv.awards, (a) => join([a.title, a.awarder, a.date, a.summary], " · "));
  simple("Publications", cv.publications, (p) => join([p.name, p.publisher, p.releaseDate], " · "));
  if (cv.skills?.length) {
    out.push("", "## Skills");
    for (const s of cv.skills) out.push(s.name ? `**${s.name}:** ${list(s.keywords).join(", ")}` : list(s.keywords).join(", "));
  }
  simple("Languages", cv.languages, (l) => join([l.language, l.fluency], " · "));
  return out.join("\n").trim() + "\n";
}

/** A removable piece of the CV: `path` is a JSON path like work[0].highlights[2] or projects (whole section). */
export interface Element {
  path: string;
  label: string;
}

const short = (s: unknown, n = 50) => {
  const t = String(s ?? "").replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** Everything `ablate` removes one at a time: each bullet, entry, skills row and section, plus the summary/label/profiles. */
export function elements(cv: Resume): Element[] {
  const els: Element[] = [];
  const b = cv.basics ?? {};
  for (const k of ["label", "summary", "profiles"]) if (b[k]) els.push({ path: `basics.${k}`, label: `basics ${k}` });
  for (const sec of ["work", "volunteer"]) {
    (cv[sec] ?? []).forEach((w: Resume, i: number) => {
      const org = w.name ?? w.company ?? w.organization ?? `#${i}`;
      if (w.summary) els.push({ path: `${sec}[${i}].summary`, label: `${org}: summary` });
      list(w.highlights).forEach((h, j) => els.push({ path: `${sec}[${i}].highlights[${j}]`, label: `${org}: "${short(h)}"` }));
    });
  }
  (cv.education ?? []).forEach((e: Resume, i: number) => {
    if (list(e.courses).length) els.push({ path: `education[${i}].courses`, label: `${e.institution}: courses` });
  });
  (cv.projects ?? []).forEach((p: Resume, i: number) => els.push({ path: `projects[${i}]`, label: `project ${p.name}` }));
  (cv.skills ?? []).forEach((s: Resume, i: number) => els.push({ path: `skills[${i}]`, label: `skills: ${s.name ?? i}` }));
  for (const sec of ["education", "projects", "skills", "certificates", "awards", "publications", "languages", "volunteer"]) {
    if (cv[sec]?.length) els.push({ path: sec, label: `section: ${sec}` });
  }
  return els;
}

/** Deep copy of `cv` with the value at `path` removed (array items are spliced out). */
export function removeAt(cv: Resume, path: string): Resume {
  const copy = structuredClone(cv);
  const keys = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) => (m[2] !== undefined ? Number(m[2]) : m[1]));
  let o: any = copy;
  for (const k of keys.slice(0, -1)) {
    o = o?.[k];
    if (o === undefined) throw new Error(`no such path: ${path}`);
  }
  const last = keys.at(-1)!;
  if (!(last in Object(o))) throw new Error(`no such path: ${path}`);
  if (Array.isArray(o) && typeof last === "number") o.splice(last, 1);
  else delete o[last];
  return copy;
}

export const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;
