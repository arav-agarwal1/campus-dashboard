import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedLinkedIn, linkedinRow, parseLinkedInCards, readLinkedIn, saveLinkedIn } from "./linkedin";
import { refreshJobSearch } from "./jobsearch";

const now = new Date("2026-12-13T12:00:00.000Z");
const card = (id: string, title: string, company: string, location: string, date = "2026-12-10") => `<li><div class="base-card" data-entity-urn="urn:li:jobPosting:${id}">
<a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/${id}?trk=x&amp;y=1"><span class="sr-only">${title}</span></a>
<h3 class="base-search-card__title">${title}</h3><h4 class="base-search-card__subtitle"><a href="https://www.linkedin.com/company/x">${company}</a></h4>
<span class="job-search-card__location">${location}</span><time class="job-search-card__listdate" datetime="${date}">3 days ago</time></div></li>`;

test("reads job cards: title, company, place, LinkedIn's own posting date, and a link without tracking", () => {
  const cards = parseLinkedInCards(card("101", "AI Engineering Intern", "Crowe &amp; Co", "Chicago, IL") + card("102", "Data Intern", "Acme", "Remote", "2026-12-01") + "<li>broken</li>");
  expect(cards).toHaveLength(2);
  expect(cards[0]).toEqual({ id: "101", title: "AI Engineering Intern", company: "Crowe & Co", location: "Chicago, IL", date: "2026-12-10", url: "https://www.linkedin.com/jobs/view/101" });
  expect(linkedinRow(cards[1])).toMatchObject({ company_name: "Acme", locations: ["Remote"], date_posted: "2026-12-01" });
});

test("a read merges the searches, stops a search at its last page, and fails only when every search fails", async () => {
  const urls: string[] = [];
  const cards = await readLinkedIn(async (url) => { urls.push(url); return new Response(card("7", "AI Intern", "Acme", "Austin, TX")); });
  expect(cards).toHaveLength(1);
  expect(urls.every((url) => url.includes("f_JT=I") && url.includes("f_TPR=r2592000"))).toBe(true);
  expect(urls).toHaveLength(16); // a short page ends each search after its first page
  await expect(readLinkedIn(async () => new Response("no", { status: 429 }))).rejects.toThrow("LinkedIn searches failed");
}, 60_000);

test("a recent read is reused, an old one is not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linkedin-"));
  try {
    expect(cachedLinkedIn(dir, now)).toBeNull();
    saveLinkedIn(dir, [{ id: "1", title: "AI Intern", company: "Acme", location: "Austin, TX", date: "2026-12-10", url: "u" }], now);
    expect(cachedLinkedIn(dir, new Date(now.getTime() + 3600_000))).toHaveLength(1);
    expect(cachedLinkedIn(dir, new Date(now.getTime() + 7 * 3600_000))).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the refresh brings in LinkedIn internships with no season in the title, and drops other-season and non-US ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linkedin-"));
  try {
    const html = card("1", "AI Engineering Intern", "Crowe", "Chicago, IL") + card("2", "Data Intern, Spring 2027", "Mill", "San Bruno, CA") + card("3", "ML Intern", "Foreign Co", "London, England, United Kingdom")
      + card("4", "AI Intern Summer 2027", "Vertiv", "Columbus, OH", "2026-10-01");
    const feeds = [{ id: "linkedin", kind: "linkedin" as const, url: "local:linkedin", rolling: true, maxAgeDays: 30 }];
    const fetcher = (async (url: string) => String(url).includes("start=0") ? new Response(html) : new Response("")) as unknown as typeof fetch;
    const result = await refreshJobSearch({ dataDir: dir, feeds, fetcher, now });
    expect(result.sources[0]).toMatchObject({ id: "linkedin", status: "ok", received: 4, accepted: 1 });
    const rows = Object.values(JSON.parse(await readFile(join(dir, "seen_jobs.json"), "utf8")).seen) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ company: "Crowe", source: "linkedin", posted: "2026-12-10" });
    expect(rows[0].apply_url).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);

test("a role LinkedIn shows as listed again recently is brought back from the freshness window", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linkedin-"));
  try {
    const url = "https://www.linkedin.com/jobs/view/1";
    await Bun.write(join(dir, "seen_jobs.json"), JSON.stringify({ seen: { [url]: { company: "Crowe", title: "AI Engineering Intern", url, status: "stale", skip_reason: "open >14 days", first_seen: "2026-09-25", posted: "2026-09-24", locations: ["Chicago, IL"] } } }));
    const feeds = [{ id: "linkedin", kind: "linkedin" as const, url: "local:linkedin", rolling: true, maxAgeDays: 30 }];
    const fetcher = (async (u: string) => String(u).includes("start=0") ? new Response(card("1", "AI Engineering Intern", "Crowe", "Chicago, IL", "2026-12-08")) : new Response("")) as unknown as typeof fetch;
    const result = await refreshJobSearch({ dataDir: dir, feeds, fetcher, now });
    const rows = Object.values(JSON.parse(await readFile(join(dir, "seen_jobs.json"), "utf8")).seen) as any[];
    expect(result.revived).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "new", posted: "2026-12-08" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
