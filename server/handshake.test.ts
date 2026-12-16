import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headcountStage } from "./feed-tables";
import { handshakeFeedRows, handshakeSummary, ingestDetails, ingestSearch, parseSearchCapture } from "./handshake";
import { refreshJobSearch } from "./jobsearch";

const now = new Date("2026-12-13T12:00:00.000Z");
const node = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ node: { job: {
  id, title, jobType: { name: "Internship" }, remote: false, hybrid: false, createdAt: "2026-12-10T14:09:10-05:00", expirationDate: "2027-01-10T00:59:59-05:00",
  description: "<p>Build <b>LLM</b> tools.</p><ul><li>Python</li></ul>", employer: { id: "9", name: "Phase3D" },
  locations: [{ displayName: "Chicago, IL" }], salaryRange: { min: 3000, max: 4000, currency: "USD", paySchedule: { behaviorIdentifier: "HOURLY_WAGE" } }, ...extra,
} } });
const capture = (edges: unknown[]) => ({ signedIn: true, responses: [
  { request: JSON.stringify({ operationName: "GetBaseData" }), body: "{}" },
  { request: JSON.stringify({ operationName: "JobSearchQuery" }), body: JSON.stringify({ data: { jobSearch: { edges } } }) },
] });
const detail = (url: string | null, applyType = "EXTERNAL", size = "10 - 50") => ({ data: { job: {
  jobApplySetting: { applyType, externalUrl: url }, employer: { institutionSize: { name: size }, location: { name: "Chicago, Illinois, United States", country: "United States" } },
} } });

test("reads postings from a captured search page with text, place and pay converted from cents", () => {
  const [job] = parseSearchCapture(capture([node("101", "AI/ML Engineering Intern")]), now);
  expect(job).toMatchObject({ id: "101", company: "Phase3D", locations: ["Chicago, IL"], workplace: "On-site", postedAt: "2026-12-10", pay: "$30–40/hr" });
  expect(job.salary).toEqual({ min: 30, max: 40, currency: "USD", interval: "hour" });
  const annual = parseSearchCapture(capture([node("102", "Intern", { salaryRange: { min: 3550000, max: 5500000, paySchedule: { behaviorIdentifier: "ANNUAL_SALARY" } } })]), now)[0];
  expect(annual.pay).toBe("$36K–55K/yr");
  expect(parseSearchCapture(capture([node("103", "Intern", { salaryRange: null })]), now)[0].pay).toBeUndefined();
});

test("keeps only recent internships, and brings in both employer-site and Handshake-only postings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "handshake-"));
  try {
    const postings = parseSearchCapture(capture([
      node("1", "AI Engineering Intern"), node("2", "AI Engineer Intern - Handshake only"), node("3", "Director of Photography"),
      node("4", "Old Intern", { createdAt: "2026-10-01T00:00:00-04:00" }),
    ]), now);
    const first = ingestSearch(dir, postings, now);
    expect(first).toMatchObject({ found: 4, kept: 2 });
    expect(first.needDetails.sort()).toEqual(["1", "2"]);
    const result = ingestDetails(dir, { "1": detail("https://boards.greenhouse.io/phase3d/jobs/5001"), "2": detail(null, "HANDSHAKE") }, now);
    expect(result).toMatchObject({ external: 1, handshakeOnly: 1 });
    expect(handshakeSummary(dir)).toEqual({ stored: 2, external: 1, handshakeOnly: 1, unchecked: 0 });
    const rows = handshakeFeedRows(dir);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === "1")).toMatchObject({ company_name: "Phase3D", apply_url: "https://boards.greenhouse.io/phase3d/jobs/5001", company_stage: "startup", pay: "$30–40/hr" });
    expect(rows.find((row) => row.id === "2")).toMatchObject({ apply_url: "https://app.joinhandshake.com/jobs/2", apply_via: "handshake" });
    // A second search does not ask again about a posting whose apply method is known.
    expect(ingestSearch(dir, postings, now).needDetails).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a remote posting takes its place from a U.S. employer, and is left out for a foreign one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "handshake-"));
  try {
    const postings = parseSearchCapture(capture([node("7", "AI Intern", { remote: true, locations: [] }), node("8", "Data Intern", { remote: true, locations: [] })]), now);
    ingestSearch(dir, postings, now);
    ingestDetails(dir, { "7": detail("https://jobs.lever.co/acme/7"), "8": { data: { job: { jobApplySetting: { applyType: "EXTERNAL", externalUrl: "https://jobs.lever.co/acme/8" }, employer: { location: { country: "India" } } } } } }, now);
    const rows = handshakeFeedRows(dir);
    expect(rows.find((row) => row.id === "7")?.locations).toEqual(["Remote (United States)"]);
    expect(rows.find((row) => row.id === "8")?.locations).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the refresh brings Handshake postings in through the normal screening, merging with the employer's own listing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "handshake-"));
  try {
    ingestSearch(dir, parseSearchCapture(capture([node("1", "AI Engineering Intern")]), now), now);
    ingestDetails(dir, { "1": detail("https://boards.greenhouse.io/phase3d/jobs/5001") }, now);
    const feeds = [{ id: "handshake", kind: "handshake" as const, url: "local:handshake", rolling: true, maxAgeDays: 30 }];
    const result = await refreshJobSearch({ dataDir: dir, feeds, fetcher: (async () => new Response("no network", { status: 500 })) as unknown as typeof fetch, now });
    expect(result.sources[0]).toMatchObject({ id: "handshake", status: "ok", received: 1, accepted: 1 });
    const saved = JSON.parse(await readFile(join(dir, "seen_jobs.json"), "utf8"));
    const rows = Object.values(saved.seen) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ company: "Phase3D", title: "AI Engineering Intern", source: "handshake", pay: "$30–40/hr", status: "new" });
    expect(rows[0].apply_url).toBe("https://boards.greenhouse.io/phase3d/jobs/5001");
    expect(rows[0].full_description).toContain("LLM");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("company size brackets with thousands separators are read correctly", () => {
  expect(headcountStage("10 - 50")).toBe("startup");
  expect(headcountStage("100 - 250")).toBe("startup");
  expect(headcountStage("250 - 1,000")).toBe("growth");
  expect(headcountStage("1,000 - 5,000")).toBe("growth");
  expect(headcountStage("5,000 - 10,000")).toBeUndefined();
  expect(headcountStage("25,000+")).toBeUndefined();
  expect(headcountStage("5001-10000")).toBeUndefined();
});
