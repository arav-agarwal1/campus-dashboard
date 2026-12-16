import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshJobSearch } from "./jobsearch";

const now = new Date("2026-12-10T12:00:00.000Z");
const feed = { id: "fixture", kind: "simplify" as const, url: "https://example.test/jobs" };
const job = { company_name: "Acme", title: "Summer 2027 Software Engineering Intern", locations: ["New York, NY, United States"], url: "https://jobs.example/acme/1", date_posted: "2026-12-01" };

test("normalizes valid U.S. internship listings, merges incrementally, and retains legacy fields", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const path = join(dataDir, "seen_jobs.json");
    await Bun.write(path, JSON.stringify({ seen: { old: { company: "Legacy", status: "ranked", first_seen: "2025-01-01", custom: true, url: "https://jobs.example/acme/1" } }, metadata: "keep" }));
    const fetcher = async () => Response.json([job, { ...job, title: "SDE Intern", url: "https://jobs.example/2", locations: ["London, UK"] }, { ...job, title: "Unrelated role", url: "https://jobs.example/3" }]);
    const result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fetcher as unknown as typeof fetch, now });
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(result.added).toBe(0);
    expect(result.updated).toBe(1);
    expect(result.metrics).toEqual({ fetched: 3, accepted: 1, rejected: 2 });
    expect(saved.metadata).toBe("keep");
    expect(saved.seen.old).toMatchObject({ company: "Legacy", status: "ranked", custom: true, title: job.title, last_seen: "2026-12-10" });
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("records isolated source failures and keeps prior jobs", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    await Bun.write(join(dataDir, "seen_jobs.json"), JSON.stringify({ seen: { saved: { status: "ranked", company: "Prior" } } }));
    const result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: (async () => new Response("bad", { status: 503 })) as unknown as typeof fetch, now });
    expect(result.sources[0]).toMatchObject({ status: "error", received: 0, accepted: 0 });
    expect(result.total).toBe(1);
    expect(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen.saved.company).toBe("Prior");
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("malformed JSON feeds are reported without blocking other sources", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const feeds = [feed, { ...feed, id: "bad", url: "https://example.test/bad" }];
    const fetcher = (async (input: RequestInfo | URL) => String(input).includes("/bad") ? new Response("<html>") : Response.json([job])) as unknown as typeof fetch;
    const result = await refreshJobSearch({ dataDir, feeds, fetcher, now });
    expect(result.sources.map(s => s.status)).toEqual(["ok", "error"]);
    expect(result.added).toBe(1);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("preserves unreadable existing job data instead of replacing it", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const path = join(dataDir, "seen_jobs.json");
    await Bun.write(path, '{"seen":');
    await expect(refreshJobSearch({ dataDir, feeds: [], now })).rejects.toThrow("left intact");
    expect(await readFile(path, "utf8")).toBe('{"seen":');
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("uses structured Lever details and merges the same requisition from two feeds", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const id = "0f8e3c1a-1b2c-4d5e-8f90-123456789abc";
    const posting = `https://jobs.lever.co/acme/${id}`;
    const feed2 = { id: "lever-acme", kind: "lever" as const, url: "https://example.test/lever", board: "acme" };
    const fetcher = (async (input: string) => String(input).endsWith("/lever") ? Response.json([{
      text: "Software Intern", hostedUrl: posting, applyUrl: posting + "/apply",
      categories: { location: "Atlanta, GA" }, descriptionPlain: "Summer 2027 full description",
      salaryRange: { min: 25, max: 31, currency: "USD", interval: "hour" },
    }]) : Response.json([{ ...job, url: posting + "/apply?utm_source=simplify" }])) as unknown as typeof fetch;
    const result = await refreshJobSearch({ dataDir, feeds: [feed, feed2], fetcher, now });
    const saved = JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8"));
    expect(result.total).toBe(1);
    expect(Object.values(saved.seen)[0]).toMatchObject({ apply_url: posting + "/apply", posting_url: posting,
      full_description: "Summer 2027 full description", pay_details: { min: 25, max: 31, period: "hour" } });
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("requires Summer 2027 membership and keeps roles whose title omits the term", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const body = [
      { ...job, title: "Engineering Intern", terms: ["Summer 2027"] },
      { ...job, title: "Engineering Intern, Summer 2026", url: "https://jobs.example/other-year", terms: ["Summer 2027"] },
      { ...job, title: "Spring 2027 Engineering Intern", url: "https://jobs.example/other-term" },
    ];
    const result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: (async () => Response.json(body)) as unknown as typeof fetch, now });
    expect(result.metrics).toEqual({ fetched: 3, accepted: 1, rejected: 2 });
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

const fixedFetch = (routes: Record<string, () => Response>) => (async (input: any, init?: any) => {
  const url = String(input);
  const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
  if (!hit) return new Response("not found", { status: 404 });
  return hit[1]();
}) as unknown as typeof fetch;

test("the same job from two sources and several locations is stored once, with every location", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const simplify = { id: "simplify", kind: "simplify" as const, url: "https://feed.test/simplify.json" };
    const table = { id: "speedy", kind: "speedyapply" as const, url: "https://feed.test/speedy.md" };
    const markdown = `| Company | Position | Location | Posting | Age |\n|---|---|---|---|---|\n| <a href="https://acme.example"><strong>Acme</strong></a> | Summer 2027 Software Engineering Intern | Boston, MA | <a href="https://jobs.example/acme/1?utm_source=speedy"><img/></a> | 2d |\n`;
    const fetcher = fixedFetch({
      "https://feed.test/simplify.json": () => Response.json([{ ...job, locations: ["New York, NY, United States"], terms: ["Summer 2027"] }]),
      "https://feed.test/speedy.md": () => new Response(markdown),
    });
    const result = await refreshJobSearch({ dataDir, feeds: [simplify, table], fetcher, now });
    const saved = JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8"));
    const rows = Object.values<any>(saved.seen);
    expect(rows).toHaveLength(1);
    expect(result.added).toBe(1);
    expect(rows[0].locations).toEqual(["New York, NY, United States", "Boston, MA"]);
    expect(rows[0].sources).toEqual(["simplify", "speedy"]);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("a Jobright listing joins the employer's row instead of adding a second one", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const simplify = { id: "simplify", kind: "simplify" as const, url: "https://feed.test/simplify.json" };
    const jobright = { id: "jobright", kind: "jobright" as const, url: "https://feed.test/jobright.md" };
    const markdown = `| Company | Job Title | Location | Work Model | Date Posted |\n| - | - | - | - | - |\n| **[Acme](https://acme.example)** | **[Summer 2027 Software Engineering Intern](https://jobright.ai/jobs/info/abc?utm_source=git)** | New York, NY, United States | On Site | Dec 9 |\n`;
    const fetcher = fixedFetch({
      "https://feed.test/simplify.json": () => Response.json([{ ...job, terms: ["Summer 2027"] }]),
      "https://feed.test/jobright.md": () => new Response(markdown),
    });
    const result = await refreshJobSearch({ dataDir, feeds: [simplify, jobright], fetcher, now });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(rows).toHaveLength(1);
    expect(result).toMatchObject({ added: 1, updated: 1 });
    expect(rows[0].url).toBe(job.url); // the employer's link, not jobright's
    expect(rows[0].sources).toEqual(["simplify", "jobright"]);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("short links resolve to the employer's link once, are cached, and match the same job from another feed", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const simplify = { id: "simplify", kind: "simplify" as const, url: "https://feed.test/simplify.json" };
    const shorts = { id: "vansh", kind: "simplify" as const, url: "https://feed.test/vansh.json", trustSeason: true, resolveShortLinks: true, maxAgeDays: 150 };
    let lookups = 0;
    const fetcher = fixedFetch({
      "https://feed.test/simplify.json": () => Response.json([{ ...job, terms: ["Summer 2027"] }]),
      "https://feed.test/vansh.json": () => Response.json([
        { ...job, url: "https://go.short.test/1e", season: "Summer", active: true, is_visible: true, date_posted: Math.floor(now.getTime() / 1000) - 86400, locations: ["Austin, TX"] },
        { ...job, title: "Fall 2027 Intern", url: "https://go.short.test/2f", season: "Fall", active: true, is_visible: true, date_posted: Math.floor(now.getTime() / 1000) - 86400 },
        { ...job, title: "Summer 2027 Old Intern", url: "https://go.short.test/3g", season: "Summer", active: true, is_visible: true, date_posted: 1_500_000_000 },
      ]),
      "https://go.short.test/": () => { lookups++; return new Response(null, { status: 302, headers: { location: job.url } }); },
    });
    const first = await refreshJobSearch({ dataDir, feeds: [simplify, shorts], fetcher, now });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(rows).toHaveLength(1);
    expect(first.added).toBe(1);
    expect(rows[0].locations).toEqual(["New York, NY, United States", "Austin, TX"]);
    expect(lookups).toBe(1); // the fall and the old posting were never looked up
    await refreshJobSearch({ dataDir, feeds: [simplify, shorts], fetcher, now });
    expect(lookups).toBe(1); // cached
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("a role already applied to is not added again under a new link", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const fetcher = fixedFetch({ "https://example.test/jobs": () => Response.json([
      { ...job, url: "https://jobs.example/acme/2", locations: ["Boston, MA"], terms: ["Summer 2027"] },
      { ...job, title: "Summer 2027 Data Intern", url: "https://jobs.example/acme/3", terms: ["Summer 2027"] },
    ]) });
    // Applied through the tracker under a different link, and recorded as applied in the file.
    const applied = [{ company: "Acme", title: "Software Engineering Intern", url: "https://jobs.example/acme/1" }];
    const result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher, now, applied });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(result.added).toBe(1);
    expect(rows.map((row) => row.title)).toEqual(["Summer 2027 Data Intern"]);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("startup feeds keep season-less internships but not other seasons, years or non-US roles", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const startup = { id: "startup", kind: "simplify" as const, url: "https://feed.test/startup.json", rolling: true, stage: "startup" as const };
    const row = (title: string, place = "San Francisco, CA") => ({ company: "Nova", role: title, applyUrl: `https://jobs.example/nova/${encodeURIComponent(title)}`, locations: [place], posted: "2026-12-01" });
    const fetcher = fixedFetch({ "https://feed.test/startup.json": () => Response.json([
      row("Software Engineering Intern"), row("Data Intern (Summer 2027)"), row("Hardware Intern (Winter 2027)"), row("Research Intern - Fall 2026"),
      row("Ops Intern 2026"), row("Marketing Intern", "Dublin, Ireland"), row("Staff Engineer"),
    ]) });
    await refreshJobSearch({ dataDir, feeds: [startup], fetcher, now });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(rows.map((r) => r.title).sort()).toEqual(["Data Intern (Summer 2027)", "Software Engineering Intern"]);
    expect(Object.fromEntries(rows.map((r) => [r.title, r.terms[0]]))).toEqual({ "Software Engineering Intern": "Rolling", "Data Intern (Summer 2027)": "Summer 2027" });
    expect(rows.every((r) => r.company_stage === "startup")).toBe(true);
    // The same feed without the rolling flag still requires Summer 2027.
    const strict = await mkdtemp(join(tmpdir(), "jobsearch-"));
    try {
      await refreshJobSearch({ dataDir: strict, feeds: [{ ...startup, rolling: false }], fetcher, now });
      expect(Object.values<any>(JSON.parse(await readFile(join(strict, "seen_jobs.json"), "utf8")).seen).map((r) => r.title)).toEqual(["Data Intern (Summer 2027)"]);
    } finally { await rm(strict, { recursive: true, force: true }); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("a bare U.S. city name counts as a U.S. location, other countries do not", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const startup = { id: "startup", kind: "simplify" as const, url: "https://feed.test/startup.json", rolling: true };
    const row = (title: string, place: string) => ({ company: "Nova", role: title, applyUrl: `https://jobs.example/nova/${encodeURIComponent(title)}`, locations: [place], posted: "2026-12-01" });
    const fetcher = fixedFetch({ "https://feed.test/startup.json": () => Response.json([
      row("A Intern", "San Francisco"), row("B Intern", "San Francisco or NYC"), row("C Intern", "London"), row("D Intern", "Cambridge, UK"), row("E Intern", "Amsterdam"),
    ]) });
    await refreshJobSearch({ dataDir, feeds: [startup], fetcher, now });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(rows.map((r) => r.title).sort()).toEqual(["A Intern", "B Intern"]);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("a posting every complete feed has stopped listing for 10 days is closed, and one a feed lists again comes back", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const fixture = (rows: any[]) => fixedFetch({ "https://example.test/jobs": () => Response.json(rows) });
    const a = { ...job, url: "https://jobs.example/acme/a", title: "Summer 2027 Data Intern", terms: ["Summer 2027"] };
    const b = { ...job, url: "https://jobs.example/acme/b", title: "Summer 2027 ML Intern", terms: ["Summer 2027"] };
    await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([a, b]), now: new Date("2026-12-01T12:00:00Z") });
    // Nine days later only one is listed: not closed yet. Eleven days later it is closed.
    let result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([a]), now: new Date("2026-12-10T12:00:00Z") });
    expect(result.closed).toBe(0);
    result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([a]), now: new Date("2026-12-12T12:00:00Z") });
    expect(result.closed).toBe(1);
    const read = async () => Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect((await read()).find((row) => row.title.includes("ML"))).toMatchObject({ status: "expired", skip_reason: "No longer listed on its source feeds" });
    // It reappears, so it is brought back to be scored again.
    result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([a, b]), now: new Date("2026-12-13T12:00:00Z") });
    expect(result.revived).toBe(1);
    expect((await read()).find((row) => row.title.includes("ML"))).toMatchObject({ status: "new" });
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("a VC board feed reads each search page, keeps U.S. internships with the company's stage, and never closes postings it did not list", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const page = (found: any[]) => new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialState: { jobs: { found } } } } })}</script>`);
    const row = (id: string, title: string, place: string[]) => ({ id, title, url: `https://jobs.example/${id}`, locations: place, searchableLocations: place, createdAt: 1796000000, organization: { name: "Nova", stage: "series_a" } });
    const fetcher = fixedFetch({
      "https://board.test/jobs?q=ml": () => page([row("a", "ML Intern", ["United States"]), row("b", "ML Intern", ["Paris, France"])]),
      "https://board.test/jobs?q=data": () => page([row("a", "ML Intern", ["United States"]), row("c", "Data Intern (Summer 2027)", ["Austin, TX"])]),
    });
    const board = { id: "vc-test", kind: "getro" as const, url: "https://board.test", rolling: true, queries: ["ml", "data"] };
    const result = await refreshJobSearch({ dataDir, feeds: [board], fetcher, now });
    const rows = Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    expect(rows.map((r) => r.title).sort()).toEqual(["Data Intern (Summer 2027)", "ML Intern"]);
    expect(rows.every((r) => r.company_stage === "startup")).toBe(true);
    expect(result.sources[0]).toMatchObject({ id: "vc-test", status: "ok", complete: false });
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("nothing posted over 30 days ago is added, and stored postings that age past 30 days are removed, while a recent one stays", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jobsearch-"));
  try {
    const row = (title: string, posted: string) => ({ company: "Acme", title, url: `https://jobs.example/acme/${encodeURIComponent(title)}`, locations: ["Austin, TX"], terms: ["Summer 2027"], date_posted: posted });
    const fixture = (rows: any[]) => fixedFetch({ "https://example.test/jobs": () => Response.json(rows) });
    const read = async () => Object.values<any>(JSON.parse(await readFile(join(dataDir, "seen_jobs.json"), "utf8")).seen);
    // A posting from 40 days before the refresh is never added; one from 5 days before is.
    await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([row("Old Intern", "2026-11-01"), row("Fresh Intern", "2026-12-05"), row("Edge Intern", "2026-11-10")]), now: new Date("2026-12-10T12:00:00Z") });
    expect((await read()).map((r) => r.title).sort()).toEqual(["Edge Intern", "Fresh Intern"]);
    // Twenty days later the Edge posting (30+ days old by then) is removed; the fresh one is 25 days old and stays.
    const result = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([row("Fresh Intern", "2026-12-05"), row("Edge Intern", "2026-11-10")]), now: new Date("2026-12-30T12:00:00Z") });
    const rows = await read();
    expect(result.aged).toBe(1);
    expect(rows.find((r) => r.title === "Edge Intern")).toMatchObject({ status: "expired", skip_reason: "Posted more than 30 days ago" });
    expect(rows.find((r) => r.title === "Fresh Intern")?.status).toBe("new");
    // A feed that keeps listing the old posting does not bring it back.
    const again = await refreshJobSearch({ dataDir, feeds: [feed], fetcher: fixture([row("Fresh Intern", "2026-12-05"), row("Edge Intern", "2026-11-10")]), now: new Date("2026-12-30T13:00:00Z") });
    expect(again.revived ?? 0).toBe(0);
    expect((await read()).find((r) => r.title === "Edge Intern")?.status).toBe("expired");
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
