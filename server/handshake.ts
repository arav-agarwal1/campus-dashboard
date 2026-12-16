// Handshake job reader, server half. The desktop app loads Handshake pages with the user's own signed-in session and hands the raw
// page data here. This module decides what to load, parses the postings, and keeps them in a staging file that the normal feed
// refresh reads, so Handshake postings get the same dedupe, applied/removed screening, age limit and ranking as every other source.
// Postings that apply on an employer's own site link to that site. Handshake-only postings are passed on too, linking to their Handshake page, since the profile can apply there.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";
import { headcountStage } from "./feed-tables";

const HOST = config.handshakeUrl;
export const HANDSHAKE_QUERIES = [
  "AI engineer intern", "machine learning intern", "generative AI intern", "LLM intern", "AI agent intern",
  "applied AI intern", "forward deployed engineer intern", "data engineer intern", "software engineer intern AI",
];
/** The one per-job lookup the reader needs: how the posting is applied to, and a little about the employer. */
export const DETAIL_QUERY = `query HsApply($id: ID!) {
  job(id: $id) {
    id
    jobApplySetting { applyType externalApplyType externalUrl alternativeExternalUrl }
    employer { institutionSize { name } location { city state country name } }
  }
}`;
const MAX_AGE_DAYS = 30;
const stagingFile = (dir: string) => join(dir, "handshake_postings.json");

export function handshakePlan(pages = 1) {
  const urls: string[] = [];
  for (const query of HANDSHAKE_QUERIES) for (let page = 1; page <= pages; page++)
    urls.push(`${HOST}/job-search?${new URLSearchParams({ query, page: String(page), per_page: "25" })}`);
  return { urls, detailQuery: DETAIL_QUERY };
}

type Apply = { type: string; url?: string; size?: string; hq?: string; hqCountry?: string };
export type HandshakePosting = {
  id: string; title: string; company: string; jobType: string; locations: string[]; workplace: "Remote" | "Hybrid" | "On-site";
  postedAt: string; expiresAt?: string; description: string; pay?: string;
  salary?: { min: number; max: number; currency: string; interval: string }; apply?: Apply; seenAt: string;
};
type Store = { updatedAt: string; jobs: Record<string, HandshakePosting> };

function readStore(dir: string): Store {
  try { const data = JSON.parse(readFileSync(stagingFile(dir), "utf8")); if (data?.jobs && typeof data.jobs === "object") return data; } catch { /* a missing or damaged file starts empty */ }
  return { updatedAt: "", jobs: {} };
}
function writeStore(dir: string, store: Store) {
  const file = stagingFile(dir);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(store)}\n`);
  renameSync(`${file}.tmp`, file);
}

const PERIOD: Record<string, { interval: string; label: string }> = {
  HOURLY_WAGE: { interval: "hour", label: "/hr" }, ANNUAL_SALARY: { interval: "year", label: "/yr" },
  MONTHLY_STIPEND: { interval: "month", label: "/mo" }, MONTHLY_SALARY: { interval: "month", label: "/mo" },
  WEEKLY_STIPEND: { interval: "week", label: "/wk" }, WEEKLY_SALARY: { interval: "week", label: "/wk" },
};
const money = (dollars: number) => dollars >= 10_000 ? `$${Math.round(dollars / 1000)}K` : `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}`;
/** Handshake stores pay in cents; an unknown schedule is left out rather than guessed. */
function payOf(job: any) {
  const range = job?.salaryRange;
  const period = PERIOD[range?.paySchedule?.behaviorIdentifier ?? ""];
  if (!range || !period || typeof range.min !== "number" || !(range.min > 0)) return {};
  const min = range.min / 100, max = (typeof range.max === "number" && range.max > 0 ? range.max : range.min) / 100;
  const text = `${min === max ? money(min) : `${money(min)}–${money(max).replace("$", "")}`}${period.label}`;
  return { pay: text, salary: { min, max, currency: range.currency ?? job.payCurrencyCode ?? "USD", interval: period.interval } };
}

/** Postings out of a captured search page. Each search result carries the full posting, so no second request is needed for text, place or pay. */
export function parseSearchCapture(capture: { responses?: Array<{ request?: string; body?: string }> }, now = new Date()): HandshakePosting[] {
  const out: HandshakePosting[] = [];
  for (const response of capture.responses ?? []) {
    let edges: any[] = [];
    try {
      const request = JSON.parse(response.request || "null");
      if ((Array.isArray(request) ? request[0] : request)?.operationName !== "JobSearchQuery") continue;
      edges = JSON.parse(response.body ?? "")?.data?.jobSearch?.edges ?? [];
    } catch { continue; }
    for (const edge of edges) {
      const job = edge?.node?.job;
      if (!job?.id || !job.title || !job.employer?.name) continue;
      const created = typeof job.createdAt === "string" ? job.createdAt.slice(0, 10) : "";
      out.push({
        id: String(job.id), title: String(job.title).trim(), company: String(job.employer.name).trim(), jobType: String(job.jobType?.name ?? ""),
        locations: [...new Set<string>((job.locations ?? []).map((place: any) => String(place?.displayName ?? "").trim()).filter(Boolean))],
        workplace: job.remote ? "Remote" : job.hybrid ? "Hybrid" : "On-site", postedAt: created, expiresAt: typeof job.expirationDate === "string" ? job.expirationDate.slice(0, 10) : undefined,
        description: typeof job.description === "string" ? job.description : "", ...payOf(job), seenAt: now.toISOString().slice(0, 10),
      });
    }
  }
  return out;
}

const isInternship = (job: HandshakePosting) => /\b(?:intern|internship|co-?op)\b/i.test(job.title);
const ageOf = (date: string, now: Date) => date ? Math.floor((now.getTime() - Date.parse(`${date}T00:00:00Z`)) / 86_400_000) : 0;

/** Merge a parsed search page into the staging file. Returns the postings that still need their apply method looked up. */
export function ingestSearch(dir: string, postings: HandshakePosting[], now = new Date()) {
  const store = readStore(dir);
  let kept = 0;
  for (const job of postings) {
    if (!isInternship(job) || ageOf(job.postedAt, now) > MAX_AGE_DAYS) continue;
    kept++;
    store.jobs[job.id] = { ...job, apply: store.jobs[job.id]?.apply };
  }
  for (const [id, job] of Object.entries(store.jobs)) if (ageOf(job.postedAt || job.seenAt, now) > MAX_AGE_DAYS + 15) delete store.jobs[id];
  store.updatedAt = now.toISOString();
  writeStore(dir, store);
  return { found: postings.length, kept, needDetails: Object.values(store.jobs).filter((job) => !job.apply).map((job) => job.id) };
}

/** Save apply methods from the per-job lookups. */
export function ingestDetails(dir: string, results: Record<string, any>, now = new Date()) {
  const store = readStore(dir);
  let external = 0, handshakeOnly = 0, failed = 0;
  for (const [id, result] of Object.entries(results ?? {})) {
    const job = result?.data?.job;
    const target = store.jobs[id];
    if (!target) continue;
    if (!job) { failed++; continue; }
    const setting = job.jobApplySetting ?? {};
    const url = [setting.externalUrl, setting.alternativeExternalUrl].find((value) => typeof value === "string" && /^https?:\/\//i.test(value));
    const location = job.employer?.location;
    // "HANDSHAKE" means the application happens inside Handshake. Anything with an employer link applies off Handshake.
    const onlyHandshake = String(setting.applyType ?? "").toUpperCase() === "HANDSHAKE" || !url;
    target.apply = { type: String(setting.applyType ?? ""), url: onlyHandshake ? undefined : url, size: job.employer?.institutionSize?.name, hq: location?.name, hqCountry: location?.country };
    if (onlyHandshake) handshakeOnly++; else external++;
  }
  store.updatedAt = now.toISOString();
  writeStore(dir, store);
  return { external, handshakeOnly, failed, summary: handshakeSummary(dir) };
}

export function handshakeSummary(dir: string) {
  const jobs = Object.values(readStore(dir).jobs);
  return {
    stored: jobs.length, external: jobs.filter((job) => job.apply?.url).length,
    handshakeOnly: jobs.filter((job) => job.apply && !job.apply.url).length, unchecked: jobs.filter((job) => !job.apply).length,
  };
}

/** Feed rows for the refresh: every posting whose apply method is known. Those without an employer link apply through Handshake itself. */
export function handshakeFeedRows(dir: string): Array<Record<string, unknown>> {
  if (!existsSync(stagingFile(dir))) return [];
  return Object.values(readStore(dir).jobs).filter((job) => job.apply).map((job) => {
    const us = /united states/i.test(job.apply?.hqCountry ?? "");
    // A remote posting names no place. Take the employer's home country as the place, and leave it out when that is not the US.
    const locations = job.locations.length ? job.locations : job.workplace === "Remote" ? (us ? ["Remote (United States)"] : []) : job.apply?.hq && us ? [job.apply.hq] : [];
    return {
      company_name: job.company, title: job.title, url: `${HOST}/jobs/${job.id}`, apply_url: job.apply!.url ?? `${HOST}/jobs/${job.id}`, apply_via: job.apply!.url ? undefined : "handshake", id: job.id, locations,
      description: job.description, date_posted: job.postedAt || undefined, pay: job.pay, salaryRange: job.salary, workplaceType: job.workplace,
      deadline: job.expiresAt, company_stage: headcountStage(job.apply?.size),
    };
  });
}
