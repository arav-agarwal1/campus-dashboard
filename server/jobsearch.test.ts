import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RANK_MODEL, rankNewJobs, rankPosting, recheckPostings, type RankChange } from "./job-ranking";
import { buildRankPosting } from "./apply/apply-url";
import { extractPublicPosting } from "./apply/public-posting";
import { computeProgress, isFromLastRun } from "./jobsearch";

const start = "2026-12-09T02:00:00.000Z";
const snap = new Map([["old-new", "new"], ["old-ranked", "ranked"]]);

test("counts postings found while searching", () => {
  const seen = { "old-new": { status: "new" }, "old-ranked": { status: "ranked" }, a: { status: "new" }, b: { status: "skipped" } };
  const p = computeProgress(seen, snap, start, null);
  expect(p.phase).toBe("search");
  expect(p.search.found).toBe(2);
  expect(p.rank).toEqual({ done: 0, total: 2, label: "" });
});

test("moves to ranking when postings leave 'new', and prefers the agent's own progress file", () => {
  const seen = { "old-new": { status: "ranked" }, "old-ranked": { status: "ranked" }, a: { status: "new" }, b: { status: "skipped" } };
  expect(computeProgress(seen, snap, start, null).rank).toEqual({ done: 1, total: 2, label: "" });
  const p = computeProgress(seen, snap, start, { phase: "rank", done: 3, total: 10, label: "Scoring batch 1 of 2" });
  expect(p.phase).toBe("rank");
  expect(p.search).toMatchObject({ done: 1, total: 1 });
  expect(p.rank).toEqual({ done: 3, total: 10, label: "Scoring batch 1 of 2" });
});

test("uses the search step counts from the progress file", () => {
  const p = computeProgress({}, snap, start, { phase: "search", done: 2, total: 6, label: "LinkedIn: AI engineering" });
  expect(p.search).toEqual({ found: 0, done: 2, total: 6, label: "LinkedIn: AI engineering" });
});

test("falls back to first_seen without a snapshot", () => {
  const p = computeProgress({ x: { status: "new", first_seen: "2026-12-09" }, y: { status: "ranked", first_seen: "2026-10-01" } }, null, start, null);
  expect(p.search.found).toBe(1);
});

test("rank-only runs start in the ranking phase even before any posting is scored", () => {
  const seen = { "old-new": { status: "new" }, "old-ranked": { status: "ranked" } };
  const p = computeProgress(seen, snap, start, null, true);
  expect(p.phase).toBe("rank");
  expect(p.rank).toEqual({ done: 0, total: 1, label: "" });
});

test("scores verified descriptions without a model and ranks a posting with no text from its title alone", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ranking-test-"));
  const common = { status: "new", company: "Example", title: "AI intern", first_seen: "2026-12-09" };
  const seen = {
    ready: { ...common, url: "https://example.test/ready", full_description: "Build LLM applications in Python and deploy data pipelines." },
    missing: { ...common, url: "https://example.test/missing" },
  };
  const saved = new Map<string, RankChange>();
  try {
    const result = await rankNewJobs({ directory, seen, signal: new AbortController().signal, now: new Date(start), applicant: null,
      save(changes) {
        for (const [key, change] of changes) saved.set(key, change);
        return [...changes.values()];
      },
      progress() {},
      async publicPosting() { return null; },
    });
    expect(result).toMatchObject({ ranked: 2, needs_review: 0, title_only: 1, waiting: 0 });
    expect(saved.get("ready")).toMatchObject({ status: "ranked", rank_method: "rules", rank_focus: "ai_engineering" });
    expect(saved.get("missing")).toMatchObject({ status: "ranked", rank_method: "title" });
    expect(Number(saved.get("missing")?.rank_score)).toBeLessThanOrEqual(74);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("does not score a posting page whose job metadata belongs to a different role", () => {
  const url = "https://example.test/jobs/123";
  const description = "Build data pipelines for production teams. ".repeat(5);
  const html = `<script type="application/ld+json">${JSON.stringify({"@type":"JobPosting",title:"Data Engineer Intern",description,datePosted:"2026-12-09"})}</script>`;
  expect(extractPublicPosting(html, "Data Engineer Intern", url)).toMatchObject({ status: "open", posted: "2026-12-09" });
  expect(extractPublicPosting(html, "Audit Associate", url)).toBeNull();
});

test("retrieves the exact Workday description from its public posting endpoint", async () => {
  const url = "https://example.wd5.myworkdayjobs.com/en-US/Careers/job/Boston/Python-Intern_R123";
  const fetcher = Object.assign(async (value: Parameters<typeof fetch>[0], init?: RequestInit) => {
    expect(value).toBe("https://example.wd5.myworkdayjobs.com/wday/cxs/example/Careers/job/Boston/Python-Intern_R123");
    expect(init?.redirect).toBe("error");
    return Response.json({ jobPostingInfo: { title: "Python Intern", location: "Boston", jobDescription: "<p>Build Python APIs.</p>" } });
  }, { preconnect: fetch.preconnect });
  const detail = await buildRankPosting({ url, company: "Example", title: "Python Intern" }, fetcher);
  expect(detail).toMatchObject({ description: "Build Python APIs.", descriptionSource: url, descriptionKind: "full", location: "Boston" });
});

test("a lookup that never settles cannot hold the run: it is title-ranked after its deadline", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ranking-hang-"));
  const common = { status: "new", company: "Example", title: "AI intern", first_seen: "2026-12-09" };
  const seen = { stuck: { ...common, url: "https://example.test/stuck" }, fine: { ...common, url: "https://example.test/fine", full_description: "Build LLM applications in Python." } };
  const saved = new Map<string, RankChange>();
  try {
    const started = Date.now();
    const result = await rankNewJobs({ directory, seen, signal: new AbortController().signal, now: new Date(start), applicant: null, lookupMs: 100,
      save(changes) { for (const [key, change] of changes) saved.set(key, change); return [...changes.values()]; },
      progress() {},
      async posting() { return new Promise<never>(() => {}); },
      async publicPosting() { return null; },
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result).toMatchObject({ ranked: 2, title_only: 1, waiting: 0 });
    expect(saved.get("stuck")).toMatchObject({ status: "ranked", rank_method: "title" });
    expect(saved.get("fine")).toMatchObject({ status: "ranked", rank_method: "rules" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("only postings from the latest refresh or the latest AI search count as new", () => {
  const runs = { refresh: "2026-12-11T15:11:36.982Z", search: "2026-12-11T15:22:25.272Z" };
  expect(isFromLastRun({ added_by: "refresh", added_run: runs.refresh }, runs)).toBe(true);
  expect(isFromLastRun({ added_by: "search", added_run: runs.search }, runs)).toBe(true);
  expect(isFromLastRun({ added_by: "refresh", added_run: "2026-12-10T23:38:05.000Z" }, runs)).toBe(false); // an older refresh
  expect(isFromLastRun({ added_by: "refresh", added_run: runs.search }, runs)).toBe(false); // wrong kind
  expect(isFromLastRun({}, runs)).toBe(false); // added before runs were tracked
  expect(isFromLastRun({ added_by: "search", added_run: runs.search }, {})).toBe(false);
});

const quiet = { signal: new AbortController().signal, progress() {}, applicant: null, now: new Date("2026-12-12T12:00:00.000Z") };
const collect = () => { const saved = new Map<string, RankChange>(); return { saved, save(changes: Map<string, RankChange>) { for (const [key, change] of changes) saved.set(key, change); return [...changes.values()]; } }; };

test("a posting a feed still lists is scored however old it is, and one nothing lists is stale", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ranking-test-"));
  const old = { status: "new", company: "Example", title: "Software Engineer Intern", first_seen: "2026-08-01", posted: "2026-08-01", full_description: "Build web services in Python and SQL. ".repeat(30) };
  const seen = {
    listed: { ...old, url: "https://example.test/a", source_type: "discovery", last_seen: "2026-12-11" },
    unlisted: { ...old, url: "https://example.test/b", source_type: "discovery", last_seen: "2026-10-01" },
  };
  const { saved, save } = collect();
  try {
    await rankNewJobs({ directory, seen, save, ...quiet, async publicPosting() { return null; } });
    expect(saved.get("listed")).toMatchObject({ status: "ranked", rank_method: "rules" });
    expect(saved.get("unlisted")).toMatchObject({ status: "stale" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("a short posting scores neutral on skills instead of low", () => {
  const job = { key: "k", company: "Nova", title: "Software Engineer Intern", url: "https://example.test/x", first_seen: "2026-12-01" };
  const thin = rankPosting(job, "Software Engineer Intern", null, "2026-12-12");
  const long = rankPosting(job, "We build things. ".repeat(80), null, "2026-12-12");
  expect(Number(thin.rank_score)).toBeGreaterThan(Number(long.rank_score));
  expect(String(thin.rank_note)).toContain("neutral");
  expect(String(thin.rank_note)).toContain("Role fit");
});

test("scores from an older formula are recomputed from the saved text without a lookup", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ranking-test-"));
  const seen = { a: { status: "ranked", rank_method: "rules", rank_score: 40, rank_model: 1, company: "Nova", title: "AI Engineer Intern", url: "https://example.test/a", first_seen: "2026-12-01",
    full_description: "Build LLM applications in Python. ".repeat(30) } };
  const { saved, save } = collect();
  try {
    const result = await rankNewJobs({ directory, seen, save, ...quiet, async publicPosting() { throw new Error("no lookup expected"); } });
    expect(result.rescored).toBe(1);
    expect(saved.get("a")).toMatchObject({ status: "ranked", rank_model: RANK_MODEL });
    expect(Number(saved.get("a")?.rank_score)).toBeGreaterThan(40);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("rechecking retires closed postings and brings open stale ones back to be scored", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ranking-test-"));
  const row = { company: "Nova", first_seen: "2026-11-20", source_type: "search" };
  const seen = {
    gone: { ...row, status: "ranked", title: "Gone Intern", url: "https://example.test/gone" },
    open: { ...row, status: "stale", skip_reason: "Outside the freshness window", title: "Open Intern", url: "https://example.test/open" },
    judged: { ...row, status: "skipped", skip_reason: "passes gates but lower fit", title: "Judged Intern", url: "https://example.test/judged" },
    hard: { ...row, status: "skipped", skip_reason: "LeetCode-style screen", title: "Hard Intern", url: "https://example.test/hard" },
  };
  const { saved, save } = collect();
  try {
    const result = await recheckPostings({ directory, seen, save, ...quiet,
      async posting() { return { status: "unverified" } as any; },
      async publicPosting(url: string) { return url.endsWith("/gone") ? { status: "closed" } : { status: "open", description: "x".repeat(300), url }; } });
    expect(saved.get("gone")).toMatchObject({ status: "expired" });
    expect(saved.get("open")).toMatchObject({ status: "new", verified_live_at: "2026-12-12" });
    expect(saved.get("judged")).toMatchObject({ status: "new" });
    expect(saved.has("hard")).toBe(false);
    expect(result).toMatchObject({ checked: 3, closed: 1, revived: 2 });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
