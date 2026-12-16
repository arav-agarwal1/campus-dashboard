import { companyTier, sizeBonus, type CompanyTier } from "../company-size";
import { fittingGradDates } from "../apply/job-fit";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config";
import { jobSourceEdits } from "../job-source-store";
import { calibrationOffset } from "../rank-calibration";
import type { PostingInput } from "../apply/apply-url";

/** RFC 4180 CSV parser (quoted fields, embedded commas/newlines, "" escapes). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); if (row.some((x) => x !== "")) rows.push(row); }
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

export type Application = {
  date: string; company: string; sector: string; role: string; role_type: string; channel: string;
  status: string; contact_person: string; fit_rating: string; notes: string; cv_file: string;
  cover_letter_file: string; source: string; fit_score: number | null; last_update: string;
  location?: string; pay?: string; description?: string;
};

/** Latest dated note in the notes column, e.g. "Rejected 2026-10-04." → 2026-10-04 */
function lastUpdate(row: Record<string, string>): string {
  const dates: string[] = [...(row.notes?.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [])].concat(row.date ? [row.date] : []);
  return dates.sort().at(-1) ?? row.date;
}

export function readTracker(): { apps: Application[]; mtime: string | null } {
  const file = join(config.jobSearchDir, "job_search_tracker.csv");
  if (!existsSync(file)) return { apps: [], mtime: null };
  const apps = parseCsv(readFileSync(file, "utf8")).map((r) => {
    const m = r.fit_rating?.match(/(\d+)\s*\/\s*100/);
    return { ...(r as any), fit_score: m ? Number(m[1]) : null, last_update: lastUpdate(r) } as Application;
  });
  return { apps, mtime: statSync(file).mtime.toISOString() };
}

export type RankedJob = PostingInput & {
  key: string; title: string; company: string; url: string; first_seen: string; status: string;
  portal: string; rank_score: number | null; rank_verdict: string | null; rank_date: string | null;
  posted: string | null;
  location: string | null; pay: string | null; description: string | null; rank_note: string | null;
  ai_engineering: boolean; rank_ineligible: boolean; grad_blocked: string | null; rank_method?: string | null;
  added_by?: string | null; added_run?: string | null; company_stage?: string | null;
  sources?: string[]; verifiedLive?: string | null; vetoOverride?: boolean; rank_veto?: string | null;
  deadline?: string | null; skip_reason?: string | null; coding_screen?: boolean; feedSeen?: string | null; terms?: string[];
};

function readJson(file: string): any {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch { return {}; }
}

/** Freshness rule (job_scraper/freshness.json in the job-search workspace; seeded from examples/job_scraper). */
type Freshness = { maxAge: number; longOpenMaxAge: number; longOpen: RegExp[] };
function loadFreshness(jobSearchDir = config.jobSearchDir): Freshness {
  const file = join(jobSearchDir, "job_scraper", "freshness.json");
  const f = readJson(file) ?? {};
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    maxAge: f.max_age_days ?? 14,
    longOpenMaxAge: f.long_open_max_age_days ?? 120,
    longOpen: (f.long_open_employers ?? []).map((n: string) => new RegExp(`^(the\\s+)?${esc(n)}(?![A-Za-z0-9])`, "i")),
  };
}

/** Days since the posting went up: `posted` if known, else `first_seen` (a floor on the real age). */
/** A posting older than this (by its posted date, or the day it was first seen when it has none) is dropped, whatever else is true of it. */
export const MAX_POSTING_AGE_DAYS = 30;
export function ageDays(j: { posted?: string | null; first_seen: string }, now = new Date()): number {
  const d = new Date(`${(j.posted || j.first_seen).slice(0, 10)}T12:00:00`);
  return Number.isFinite(d.getTime()) ? Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86_400_000)) : 0;
}

/** Interview-format rule (job_scraper/interview_screens.json in the job-search workspace; seeded from examples/job_scraper). */
type Screens = { penalty: number; swe: RegExp | null; ai: RegExp | null; employers: RegExp[] };
function loadScreens(jobSearchDir = config.jobSearchDir): Screens {
  const file = join(jobSearchDir, "job_scraper", "interview_screens.json");
  const f = readJson(file) ?? {};
  const pattern = (value: unknown) => {
    try { return typeof value === "string" && value ? new RegExp(value, "i") : null; }
    catch { return null; }
  };
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    penalty: f.penalty ?? 15,
    swe: pattern(f.generic_swe_titles),
    ai: pattern(f.ai_titles),
    employers: (f.leetcode_heavy_employers ?? []).map((n: string) => new RegExp(`^(the\\s+)?${esc(n)}(?![A-Za-z0-9])`, "i")),
  };
}

/** A posting is live while a feed still lists it, or a link check found it open, within this window. */
export const LIVE_WINDOW_MS = 10 * 86_400_000;
export function isLive(job: { feedSeen?: string | null; verifiedLive?: string | null }, now = Date.now()) {
  return [job.feedSeen, job.verifiedLive].some((date) => { const at = Date.parse(date ?? ""); return Number.isFinite(at) && now - at < LIVE_WINDOW_MS; });
}

export function rankGates(jobSearchDir: string, now: Date) {
  const freshness = loadFreshness(jobSearchDir);
  const screens = loadScreens(jobSearchDir);
  const longOpen = (company: string) => freshness.longOpen.some((pattern) => pattern.test(company.trim()));
  return {
    stale(job: { company: string; posted?: string | null; first_seen: string }) {
      const age = ageDays(job, now);
      return age > (longOpen(job.company) ? freshness.longOpenMaxAge : freshness.maxAge);
    },
    screened(job: { company: string; title: string }) {
      return screens.employers.some((pattern) => pattern.test(job.company.trim())) &&
        !!screens.swe?.test(job.title) && !screens.ai?.test(job.title);
    },
  };
}

export type FreshJob = RankedJob & { age: number; long_open: boolean; leetcode: boolean; ai_title: boolean; screened: boolean; company_size: CompanyTier | null };

const aiTitle = /\b(?:ai|ml|llm|machine learning|artificial intelligence|generative ai)\b/i;
const engineeringTitle = /\b(?:engineer(?:ing)?|developer|software)\b/i;
/** Feed order before any learned nudge: fit score plus the AI-role and company-size preferences, minus the coding-screen penalty. */
export const feedPriority = (job: FreshJob) => priority(job, loadScreens().penalty);
const priority = (job: FreshJob, penalty: number) => (job.rank_score ?? 0) + (job.ai_engineering ? 8 : 0) - (job.leetcode && !job.ai_title ? penalty : 0) + sizeBonus(job.company_size);

/**
 * Keep eligible postings within the freshness window and order by profile fit, the AI engineering preference and a nudge toward smaller companies.
 * Keep the coding-screen preference reversible for the feed while honoring existing default callers.
 */
export function freshJobs(jobs: RankedJob[], options: { includeScreened?: boolean } = {}): FreshJob[] {
  const f = loadFreshness();
  const sc = loadScreens();
  return jobs
    .map((j) => {
      const age = ageDays(j);
      const company = j.company.trim();
      const long_open = f.longOpen.some((re) => re.test(company));
      const leetcode = !!j.coding_screen || sc.employers.some((re) => re.test(company));
      const ai_title = !!sc.ai?.test(j.title);
      const screened = !!j.coding_screen || /leetcode.style screen|timed coding|coding assessment/i.test(j.skip_reason ?? "")
        || (leetcode && !ai_title && !!sc.swe?.test(j.title));
      return { ...j, age, long_open, leetcode, ai_title, screened, company_size: companyTier(company) ?? (j.company_stage === "startup" || j.company_stage === "growth" ? j.company_stage : null) };
    })
    .filter((j) => j.age <= MAX_POSTING_AGE_DAYS)
    .filter((j) => options.includeScreened || !j.screened)
    .filter((j) => {
      const deadline = /^\d{4}-\d{2}-\d{2}$/.test(j.deadline ?? "") ? Date.parse(j.deadline + "T23:59:59") : NaN;
      if (Number.isFinite(deadline) && deadline < Date.now()) return false;
      // A posting an employer feed still lists (or a link check found open) is live whatever its age: internships stay open for months.
      const fresh = j.age <= f.maxAge || (j.long_open && j.age <= f.longOpenMaxAge) || deadline >= Date.now() || isLive(j);
      return fresh && (!j.rank_ineligible || j.grad_blocked || (options.includeScreened && j.screened && j.status === "skipped"));
    })
    .sort((a, b) => priority(b, sc.penalty) - priority(a, sc.penalty) || a.age - b.age);
}

/**
 * The veto text when the only thing blocking a posting is its graduation window and an alternative graduation date would fit it
 * (the user can choose to state one of GRADUATION_ALTERNATIVES for one application). Null otherwise.
 */
function gradOnlyBlock(v: any): string | null {
  const veto = typeof v.rank_veto === "string" ? v.rank_veto : "";
  if (!veto || !/graduat/i.test(veto) || /\bmba\b|master|ph\.?d|graduate[- ]only|graduate (student|program|degree)|citizen|sponsor|clearance|relocat|term-time|on-?site|hybrid/i.test(veto)) return null;
  const w = fittingGradDates(veto);
  return w.window && w.options.length ? veto : null;
}

export function readRanked(): RankedJob[] {
  const file = join(config.jobSearchDir, "job_scraper", "seen_jobs.json");
  const data = readJson(file);
  const seen = data?.seen ?? data;
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "") || null;
  if (!seen || typeof seen !== "object") return [];
  const edits = jobSourceEdits();
  const { offset } = calibrationOffset();
  const score = (v: any) => typeof v.rank_score !== "number" ? null
    : v.rank_method === "ai" && offset ? Math.max(0, Math.min(100, Math.round(v.rank_score + offset))) : v.rank_score;
  return Object.entries(seen).flatMap(([key, value]) => {
    if (!value || typeof value !== "object") return [];
    const base = value as Record<string, any>;
    const v = base.status === "applied" ? base : { ...base, ...edits.get(key) };
    const title = text(v.title), company = text(v.company), url = text(v.url);
    if (!title || !company || !url || !/^https?:\/\//i.test(url)) return [];
    const extra = Array.isArray(v.locations) ? v.locations : Array.isArray(v.also_locations) ? v.also_locations : [];
    const locations = [...new Set([text(v.location), ...extra.map((place: any) => text(place) ?? text(place?.name))].filter((place): place is string => !!place))];
    const pay = v.pay_details ?? v.payDetails;
    return [{
      key, title, company, url, sourceEditedAt: text(v.source_edited_at), sourceStatus: v.source_status, first_seen: text(v.first_seen) ?? "", status: text(v.status) ?? "new",
      portal: text(v.portal) ?? text(v.source) ?? "unknown", posted: text(v.posted), rank_score: score(v), rank_method: text(v.rank_method),
      rank_verdict: text(v.rank_verdict), rank_date: text(v.rank_date), deadline: text(v.deadline), skip_reason: text(v.skip_reason),
      feedSeen: v.source_type === "discovery" ? text(v.last_seen) : null,
      added_by: text(v.added_by), added_run: text(v.added_run), company_stage: text(v.company_stage),
      sources: Array.isArray(v.sources) ? v.sources.filter((source: unknown): source is string => typeof source === "string") : [text(v.portal) ?? text(v.source)].filter((source): source is string => !!source),
      verifiedLive: text(v.verified_live_at), vetoOverride: v.veto_override === true, rank_veto: text(v.rank_veto),
      terms: Array.isArray(v.terms) ? v.terms.filter((term: unknown): term is string => typeof term === "string").slice(0, 8) : [],
      location: locations.join(" · ") || null, locations, pay: text(v.pay), description: text(v.full_description) ?? text(v.description),
      descriptionIsExcerpt: !text(v.full_description) && !!text(v.description) && v.status === "ranked",
      descriptionSource: text(v.description_source ?? v.descriptionSource),
      postingUrl: text(v.posting_url ?? v.postingUrl), applyUrl: text(v.apply_url ?? v.applyUrl),
      workplace: text(v.workplace ?? v.workplace_type), remoteRegion: text(v.remote_region ?? v.remoteRegion),
      manual: v.easy_apply === true || v.easyApply === true || v.application_type === "easy",
      payDetails: pay && typeof pay === "object" ? {
        min: typeof pay.min === "number" ? pay.min : undefined, max: typeof pay.max === "number" ? pay.max : undefined,
        currency: text(pay.currency) ?? undefined, period: text(pay.period) ?? undefined, source: text(pay.source) ?? undefined,
      } : null,
      rank_note: [text(v.rank_note) ?? text(v.triage_note), v.rank_method === "ai" && offset && typeof v.rank_score === "number" ? `AI score ${v.rank_score}, ${offset > 0 ? "+" : ""}${offset} to match how your drafts score.` : null].filter(Boolean).join(" ") || null, coding_screen: v.coding_screen === true || v.rank_coding_screen === true,
      ai_engineering: v.rank_focus === "ai_engineering" || (v.rank_focus !== "other" && aiTitle.test(title) && engineeringTitle.test(title)),
      rank_ineligible: v.veto_override !== true && (v.rank_location === "FAIL" || v.rank_eligibility === "FAIL" || !!v.rank_veto),
      grad_blocked: gradOnlyBlock(v),
    }];
  });
}

/** Map tracker statuses onto dashboard pipeline columns. */
export const PIPELINE: Record<string, string> = {
  drafted: "Ready to submit",
  held: "Ready to submit",
  applied: "Submitted",
  interview: "Interviewing",
  offer: "Offer",
  hired: "Offer",
  rejected: "Closed",
  ghosted: "Closed",
  skipped: "Closed",
  withdrawn: "Closed",
};
