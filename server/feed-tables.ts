/**
 * Parsers for job lists published as markdown/HTML tables in GitHub READMEs:
 * speedyapply (2027-AI-College-Jobs) and Jobright (jobright-ai/*-Internship).
 * Each returns plain records in the shape the discovery normalizer already understands.
 */

export type TableJob = {
  company_name: string; title: string; url: string; locations: string[]; date_posted?: string;
  pay?: string; salaryRange?: { min?: number; max?: number; currency: string; interval: string };
  workplaceType?: string; terms: string[];
};

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const plain = (cell: string) => cell
  .replace(/<[^>]*>/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__/g, "")
  .replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (entity) => ENTITIES[entity] ?? entity).replace(/\s+/g, " ").trim();
const href = (cell: string) => cell.match(/href="([^"]+)"/)?.[1] ?? cell.match(/\]\((https?:\/\/[^)\s]+)\)/)?.[1];
const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((cell) => cell.trim());

/** Rows of every table in the document, keyed by lowercase header name. Handles tables with different column sets. */
function* tableRows(markdown: string): Generator<Record<string, string>> {
  let header: string[] | null = null;
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) { if (header && !line.trim()) header = null; continue; }
    const row = cells(line);
    if (row.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
    if (!header) { header = row.map((cell) => plain(cell).toLowerCase()); continue; }
    if (row.length !== header.length) continue;
    yield Object.fromEntries(header.map((name, index) => [name, row[index]!]));
  }
}

/** A season or year other than Summer 2027 in the title means this is not the posting we want. */
const OTHER_TERM = /\b(?:fall|spring|winter)\s+(?:of\s+)?2027\b|\b(?:summer|fall|spring|winter)\s+(?:of\s+)?20(?!27)\d{2}\b/i;

const dayStamp = (date: Date) => date.toISOString().slice(0, 10);
function daysAgo(age: string, now: Date) {
  const match = age.trim().match(/^(\d+)\s*(h|d|w|mo|m|y)\b/i);
  if (!match) return undefined;
  const n = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const days = unit === "d" ? n : unit === "w" ? n * 7 : unit === "mo" ? n * 30 : unit === "y" ? n * 365 : 0;
  return dayStamp(new Date(now.getTime() - days * 86_400_000));
}

function salary(text: string) {
  const amounts = [...text.matchAll(/\$\s*([\d,]+(?:\.\d+)?)\s*([kK])?/g)].map((m) => Number(m[1]!.replace(/,/g, "")) * (m[2] ? 1000 : 1));
  if (!amounts.length) return {};
  const interval = /\/\s*(?:hr|hour)|per hour/i.test(text) ? "hour" : /\/\s*(?:mo|month)/i.test(text) ? "month" : /\/\s*(?:wk|week)/i.test(text) ? "week" : "year";
  return { pay: text.trim(), salaryRange: { min: Math.min(...amounts), max: Math.max(...amounts), currency: "USD", interval } };
}

export function parseSpeedyApply(markdown: string, now = new Date()): TableJob[] {
  const jobs: TableJob[] = [];
  for (const row of tableRows(markdown)) {
    const company = plain(row.company ?? ""), title = plain(row.position ?? ""), url = href(row.posting ?? "");
    if (!company || !title || !url || OTHER_TERM.test(title)) continue;
    const place = plain(row.location ?? "").replace(/\s*\+\d+$/, "");
    jobs.push({ company_name: company, title, url, locations: place ? [place] : [], date_posted: daysAgo(plain(row.age ?? ""), now),
      ...salary(plain(row.salary ?? "")), terms: ["Summer 2027"] });
  }
  return jobs;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function monthDay(text: string, now: Date) {
  const match = text.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})$/);
  const month = match ? MONTHS.indexOf(match[1]!.toLowerCase()) : -1;
  if (!match || month < 0) return undefined;
  let date = new Date(Date.UTC(now.getUTCFullYear(), month, Number(match[2])));
  if (date.getTime() > now.getTime() + 2 * 86_400_000) date = new Date(Date.UTC(now.getUTCFullYear() - 1, month, Number(match[2])));
  return dayStamp(date);
}

export function parseJobright(markdown: string, now = new Date()): TableJob[] {
  const jobs: TableJob[] = [];
  let lastCompany = "";
  for (const row of tableRows(markdown)) {
    // A "↳" company cell means "same company as the row above", so a second role of one employer does not read as a company named "↳".
    const named = plain(row.company ?? "");
    const company = /^[↳└⮡]+$/.test(named) ? lastCompany : named;
    if (company) lastCompany = company;
    const title = plain(row["job title"] ?? "");
    const link = href(row["job title"] ?? "");
    // Only postings that name 2027 in the title are Summer 2027 candidates; the lists mix in earlier years.
    if (!company || !title || !link || !/\b2027\b|\bFY\s?27\b/i.test(title) || OTHER_TERM.test(title)) continue;
    let url: string;
    try { const parsed = new URL(link); if (parsed.hostname !== "jobright.ai") continue; parsed.search = ""; parsed.hash = ""; url = parsed.toString(); }
    catch { continue; }
    const place = plain(row.location ?? "");
    const model = plain(row["work model"] ?? "").replace(/\s+/g, "");
    jobs.push({ company_name: company, title, url, locations: place ? [place] : [], date_posted: monthDay(plain(row["date posted"] ?? ""), now),
      workplaceType: model || undefined, terms: ["Summer 2027"] });
  }
  return jobs;
}

/**
 * A startup internship list with Company | Role | Location | Posted columns, where the role cell links to the posting
 * (punyakrit/startup-internships-2027, built from RemJobs' public lists).
 */
export function parseStartupList(markdown: string): TableJob[] {
  const jobs: TableJob[] = [];
  for (const row of tableRows(markdown)) {
    const company = plain(row.company ?? ""), title = plain(row.role ?? ""), url = href(row.role ?? "");
    if (!company || !title || !url || OTHER_TERM.test(title)) continue;
    const place = plain(row.location ?? "").replace(/\s*\(remote\)\s*$/i, "");
    jobs.push({ company_name: company, title, url, locations: place ? [place] : [], date_posted: plain(row.posted ?? "") || undefined, terms: [] });
  }
  return jobs;
}

const GETRO_STAGE: Record<string, "startup" | "growth"> = { pre_seed: "startup", seed: "startup", series_a: "startup", series_b: "growth", series_c: "growth", series_d: "growth", series_e: "growth", series_f: "growth", growth: "growth", public: "growth", ipo: "growth" };

/**
 * A VC portfolio job board built on Getro (Techstars, General Catalyst, Accel...). Its page carries the first 20 jobs for a search
 * in the page data, each with the company's funding stage and a direct link to the employer's posting.
 */
export function parseGetroPage(html: string): Array<Record<string, unknown>> {
  const data = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) return [];
  let found: any[] = [];
  try { found = JSON.parse(data)?.props?.pageProps?.initialState?.jobs?.found ?? []; } catch { return []; }
  return found.flatMap((job) => {
    if (!job || typeof job.title !== "string" || typeof job.url !== "string" || typeof job.organization?.name !== "string") return [];
    const places: string[] = Array.isArray(job.locations) ? job.locations.filter((place: unknown): place is string => typeof place === "string") : [];
    // "Remote" alone says nothing about where; the board's own location index says whether the United States is allowed.
    if (Array.isArray(job.searchableLocations) && job.searchableLocations.includes("United States")) places.push("United States");
    const cents = (value: unknown) => typeof value === "number" && value > 0 ? value / 100 : undefined;
    const min = cents(job.compensationAmountMinCents), max = cents(job.compensationAmountMaxCents);
    return [{ company_name: job.organization.name, title: job.title, url: job.url, locations: places, createdAt: job.createdAt,
      company_stage: GETRO_STAGE[String(job.organization.stage ?? "")],
      salaryRange: job.compensationPublic && (min || max) ? { min, max, currency: job.compensationCurrency ?? "USD", interval: job.compensationPeriod ?? "year" } : undefined }];
  });
}

/** A Jobright headcount bracket ("11-50", "5001-10000") as the startup/growth label. Bigger employers are left to the company-size table. */
export function headcountStage(size: unknown): "startup" | "growth" | undefined {
  const top = Number(String(size ?? "").replace(/,/g, "").match(/\d+/g)?.pop());
  if (!Number.isFinite(top)) return undefined;
  return top <= 250 ? "startup" : top <= 5000 ? "growth" : undefined;
}

/**
 * An intern-list.com category (Jobright's minisite, jobright.ai/minisites-jobs/intern/us/<category>). The page data carries the 50 newest
 * postings with location, pay, work model, headcount bracket and the qualifications text.
 */
export function parseInternListPage(html: string): Array<Record<string, unknown>> {
  const data = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) return [];
  let found: any[] = [];
  try { found = JSON.parse(data)?.props?.pageProps?.initialJobs ?? []; } catch { return []; }
  return found.flatMap((job) => {
    if (!job || typeof job.title !== "string" || typeof job.company !== "string" || typeof job.applyUrl !== "string") return [];
    let url: string;
    try { const parsed = new URL(job.applyUrl); if (parsed.hostname !== "jobright.ai") return []; parsed.search = ""; parsed.hash = ""; url = parsed.toString(); }
    catch { return []; }
    const places = typeof job.location === "string" ? job.location.split(/\s*;\s*/).filter(Boolean) : [];
    const pay = typeof job.salary === "string" && !/^n\/?a$/i.test(job.salary.trim()) ? job.salary.trim() : undefined;
    return [{ company_name: job.company.trim(), title: job.title.trim(), url, locations: places,
      date_posted: typeof job.postedDate === "number" ? job.postedDate : undefined,
      workplaceType: typeof job.workModel === "string" ? job.workModel.replace(/\s+/g, "") : undefined,
      pay, description: typeof job.qualifications === "string" ? job.qualifications : undefined, company_stage: headcountStage(job.companySize) }];
  });
}
