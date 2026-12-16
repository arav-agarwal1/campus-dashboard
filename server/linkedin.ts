// LinkedIn internship reader. LinkedIn lists many internships that the public GitHub and startup lists never carry, so the feed
// refresh also reads LinkedIn's public job-search pages (no sign-in). It is a handful of searches a few times a day, kept low on purpose:
// the results are cached, and an automated read of LinkedIn is for personal use only.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEARCH_URL = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search";
/** One search per role family the dashboard cares about, plus the generic Summer 2027 ones. */
export const LINKEDIN_QUERIES = [
  "AI engineer intern", "machine learning intern", "generative AI intern", "LLM intern", "AI agent intern", "applied AI intern",
  "forward deployed engineer intern", "AI automation intern", "AI solutions intern", "data engineer intern", "data science intern",
  "data analyst intern", "analytics engineer intern", "software engineer intern summer 2027", "AI intern summer 2027", "IT AI intern",
];
const PAGES = 2;
const PAUSE_MS = process.env.NODE_ENV === "test" ? 0 : 1200;
/** A read takes about a minute, so the feed refresh reuses the last one until it is this old. */
export const LINKEDIN_REUSE_MS = 6 * 3600_000;
const cacheFile = (dir: string) => join(dir, "linkedin_postings.json");

export type LinkedInCard = { id: string; title: string; company: string; location: string; date: string | null; url: string };

const entities = (text: string) => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
  .replace(/&#(\d+);/g, (_, n) => { const cp = Number(n); return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""; });
const clean = (html: string) => entities(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

/** Parse one page of LinkedIn's search response: a flat list of job cards. A card that cannot be read is skipped. */
export function parseLinkedInCards(html: string): LinkedInCard[] {
  const cards: LinkedInCard[] = [];
  for (const chunk of html.split(/data-entity-urn="urn:li:jobPosting:/).slice(1)) {
    const id = chunk.match(/^(\d+)/)?.[1];
    const title = clean(chunk.match(/class="base-search-card__title"[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? "");
    const company = clean(chunk.match(/class="base-search-card__subtitle"[^>]*>([\s\S]*?)<\/h4>/i)?.[1] ?? "");
    if (!id || !title || !company) continue;
    const link = chunk.match(/class="base-card__full-link[^"]*"[^>]*href="([^"]+)"/i)?.[1];
    cards.push({
      id, title, company, location: clean(chunk.match(/class="job-search-card__location"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ""),
      date: chunk.match(/class="job-search-card__listdate[^"]*"[^>]*datetime="([^"]+)"/i)?.[1] ?? null,
      url: link ? entities(link).split("?")[0] : `https://www.linkedin.com/jobs/view/${id}`,
    });
  }
  return cards;
}

/** Feed rows for the refresh. The posting date is LinkedIn's own, so a role the employer re-listed counts from the re-listing. */
export const linkedinRow = (card: LinkedInCard) => ({
  company_name: card.company, title: card.title, url: card.url, id: card.id, locations: card.location ? [card.location] : [], date_posted: card.date ?? undefined,
});

const searchUrl = (query: string, page: number) => `${SEARCH_URL}?${new URLSearchParams({
  keywords: query, location: "United States", f_TPR: "r2592000", f_JT: "I", sortBy: "DD", start: String((page - 1) * 10) })}`;

/** Read every search, one after another. A search that fails is skipped; the read fails only when all of them do. */
export async function readLinkedIn(get: (url: string) => Promise<Response>, signal?: AbortSignal): Promise<LinkedInCard[]> {
  const found = new Map<string, LinkedInCard>();
  let attempts = 0, failures = 0;
  for (const query of LINKEDIN_QUERIES) for (let page = 1; page <= PAGES; page++) {
    attempts++;
    try {
      const response = await get(searchUrl(query, page));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const cards = parseLinkedInCards(await response.text());
      for (const card of cards) found.set(card.id, card);
      if (cards.length < 10) break; // the last page of this search
    } catch (error) { if (signal?.aborted) throw error; failures++; }
    await new Promise((done) => setTimeout(done, PAUSE_MS));
  }
  if (failures === attempts) throw new Error("LinkedIn searches failed");
  return [...found.values()];
}

/** The cards from the last read, or null when there is none or it is old. */
export function cachedLinkedIn(dir: string, now: Date): LinkedInCard[] | null {
  try {
    if (!existsSync(cacheFile(dir))) return null;
    const saved = JSON.parse(readFileSync(cacheFile(dir), "utf8"));
    return now.getTime() - Date.parse(saved.fetchedAt) < LINKEDIN_REUSE_MS && Array.isArray(saved.cards) ? saved.cards : null;
  } catch { return null; }
}
export function saveLinkedIn(dir: string, cards: LinkedInCard[], now: Date) {
  const temp = `${cacheFile(dir)}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ fetchedAt: now.toISOString(), cards }, null, 1)}\n`, { mode: 0o600 });
  renameSync(temp, cacheFile(dir));
}
