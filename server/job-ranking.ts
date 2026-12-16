import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRankPosting, type PostingInput } from "./apply/apply-url";
import { explainJobFit } from "./apply/job-fit";
import { loadApplicant } from "./apply/profile";
import { readPublicPosting } from "./apply/public-posting";
import type { Applicant } from "./apply/types";
import { ageDays, isLive, MAX_POSTING_AGE_DAYS, parseCsv, rankGates } from "./connectors/jobs";
import { DEGREE_RULES_VERSION, graduateOnly } from "./job-quality";

const LOOKUP_CONCURRENCY = 12;
const RETRY_AFTER_MS = 24 * 3600_000;
const LOOKUP_DEADLINE_MS = 25_000; // hard cap per posting, whatever the network does
const LOOKUP_VERSION = 4; // 4: postings saved with only a short excerpt are looked up again for their full text
const RANK_RUN_MS = 5 * 60_000;
/** Bump when the scoring formula changes so existing scores are recomputed from their saved text. */
export const RANK_MODEL = 3;
const THIN_TEXT = 700; // postings shorter than this say too little to judge skills or experience
const RECHECK_EVERY_MS = 7 * 86_400_000;
const RECHECK_LIMIT = 150;

type RankJob = PostingInput & { key: string; posted?: string; first_seen: string; feedSeen?: string | null; verifiedLive?: string | null };
export type RankChange = {
  status: "ranked" | "stale" | "skipped" | "expired" | "needs_review" | "new";
  [field: string]: string | number | boolean | null | undefined;
};

type RankOptions = {
  directory: string;
  seen: Record<string, unknown>;
  save: (changes: Map<string, RankChange>) => RankChange[];
  progress: (done: number, total: number, label: string) => void;
  signal: AbortSignal;
  posting?: typeof buildRankPosting;
  publicPosting?: typeof readPublicPosting;
  applicant?: Applicant | null;
  now?: Date;
  lookupMs?: number;
};

const text = (value: unknown, max = 500) => typeof value === "string" ? value.trim().slice(0, max) || null : null;
const day = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) && Number.isFinite(Date.parse(value.slice(0, 10))) ? value.slice(0, 10) : null;
const roleKey = (company: string, title: string) => [company, title].map((s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "")).join("|");
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

function readOptional(file: string) {
  try { return readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function readJob(key: string, row: Record<string, unknown>): RankJob | null {
  const company = text(row.company), title = text(row.title), url = text(row.url, 4096);
  if (!company || !title || !url || !/^https?:\/\//i.test(url)) return null;
  return {
    key, company, title, url, first_seen: day(row.first_seen) ?? "", posted: day(row.posted) ?? undefined,
    feedSeen: row.source_type === "discovery" ? day(row.last_seen) : null, verifiedLive: day(row.verified_live_at),
    postingUrl: text(row.posting_url ?? row.postingUrl, 4096), applyUrl: text(row.apply_url ?? row.applyUrl, 4096),
    location: text(row.location), locations: Array.isArray(row.locations) ? row.locations.filter((value) => typeof value === "string") : [],
    pay: text(row.pay), deadline: day(row.deadline), description: text(row.full_description, 80_000),
    descriptionSource: text(row.description_source ?? row.descriptionSource, 4096),
    workplace: text(row.workplace ?? row.workplace_type), remoteRegion: text(row.remote_region ?? row.remoteRegion),
    manual: row.easy_apply === true || row.easyApply === true || row.application_type === "easy",
  };
}

// Default rule-scorer signals for an AI/data-focused student; edit them to match your profile. They only score when the posting mentions them.
const SKILL_SIGNALS: [string, RegExp][] = [
  ["Python", /\bpython\b/i], ["SQL", /\bsql\b/i], ["Java/C/C++", /\bjava\b|\bc\+\+|\bembedded c\b/i],
  ["JavaScript/React", /\b(?:javascript|typescript|react(?:\.js)?|node\.js)\b/i],
  ["LLM applications", /\b(?:llms?|large language models?|generative ai|genai|agentic ai|ai agents?|rag|prompt engineering)\b/i],
  ["evaluation and data quality", /\b(?:model evaluation|ai evaluation|data quality|regression test|test automation|validation pipelines?)\b/i],
  ["computer vision and OCR", /\b(?:computer vision|ocr|multimodal|document intelligence)\b/i],
  ["data engineering", /\b(?:databricks|data pipelines?|etl|data lake|data engineering|airflow)\b/i],
  ["cloud and deployment", /\b(?:azure|docker|linux|containerization|deploy(?:ment|ing)|ci\/cd)\b/i],
  ["analytics", /\b(?:pandas|plotly|data analysis|data analytics|business intelligence|dashboards?)\b/i],
];
const EXPERIENCE_SIGNALS: [string, RegExp][] = [
  ["building AI workflows", /\b(?:ai workflows?|ai agents?|agentic|llm applications?|generative ai applications?|ai automation)\b/i],
  ["engineering data pipelines", /\b(?:data ingest(?:ion)?|data pipelines?|etl|data engineering|data integration)\b/i],
  ["financial technology", /\b(?:fintech|underwriting|credit risk|lending|financial data)\b/i],
  ["sports technology", /\b(?:sports analytics|athlete performance|sports technology)\b/i],
  ["stakeholder delivery", /\b(?:consulting|client[- ]facing|stakeholder|requirements gathering|process improvement)\b/i],
];
const roleAI = /\b(?:ai|ml|llm|machine learning|deep learning|artificial intelligence|multimodal)\b/i;
const workAI = /\b(?:design|build|develop|deploy|integrate|operate|implement|evaluate|train|fine[- ]tun)\w*\b[^\n.!?]{0,100}\b(?:ai agents?|ai systems?|ai applications?|ai models?|llms?|generative ai|machine learning|computer vision|large language models?)\b/i;
const namedScreen = /\b(?:hackerrank|codesignal|codility|leetcode|timed coding (?:assessment|test|challenge))\b/i;
const screenContext = /\b(?:candidates? (?:will|must)|hiring process|interview process|as part of (?:the|our)|required to complete|online (?:coding )?assessment)\b/i;
const verdict = (score: number) => score >= 75 ? "Strong Fit" : score >= 60 ? "Good Fit" : score >= 45 ? "Moderate Fit" : score >= 30 ? "Weak Fit" : "Poor Fit";
const expired = (date: string | null | undefined, today: string) => !!date && date < today;

export function rankPosting(job: RankJob, body: string, applicant: Applicant | null, today: string): RankChange {
  const fit = explainJobFit({ title: job.title, company: job.company, description: body, ai_engineering: false }, applicant);
  const role = job.title.replace(/\s+/g, " ");
  const focuses = fit.focus;
  const aiEngineering = workAI.test(body) && (roleAI.test(role) || focuses.includes("ai_solutions")) ||
    /\b(?:ai|ml|machine learning|computer vision|applied ai)\s+(?:engineer\w*|scientist|research)\b/i.test(role);
  const skills = SKILL_SIGNALS.filter(([, regex]) => regex.test(body)).map(([label]) => label);
  const experience = EXPERIENCE_SIGNALS.filter(([, regex]) => regex.test(body)).map(([label]) => label);
  // A short posting (or just a title) cannot show skills or experience, so those parts score neutral instead of low.
  const thin = body.length < THIN_TEXT;
  const technical = thin ? Math.max(55, Math.min(95, 25 + 12 * skills.length)) : Math.min(95, 25 + 12 * skills.length);
  const experienceMatch = Math.min(92, (thin ? 50 : 33) + 17 * experience.length + (aiEngineering ? 12 : 0));
  const behavioral = 50 + (/\b(?:ownership|initiative|cross-functional|collaborat\w+|mentor\w+)\b/i.test(body) ? 12 : 0);
  const career = aiEngineering ? 95 : focuses.some((focus) => ["ai_solutions", "vision", "sports"].includes(focus)) ? 83 :
    focuses.some((focus) => ["data", "fintech", "software", "consulting", "product"].includes(focus)) ? 67 : 36;
  const score = Math.round(technical * .3 + experienceMatch * .25 + behavioral * .15 + career * .3);
  const screen = body.split(/[.\n]/).some((line) => namedScreen.test(line) && screenContext.test(line));
  const graduate = graduateOnly(role, body);
  const veto = screen ? "timed coding assessment" : graduate ? graduate :
    fit.graduation.state === "conflict" ? `Graduation requirement: ${fit.graduation.posting}` :
    fit.coOp.state === "conflict" ? `Co-op availability: ${fit.coOp.posting}` : null;
  const evidence = `${skills.length ? `Matched posting terms: ${skills.slice(0, 5).join(", ")}.` : thin ? "The posting says little, so skills and experience count as neutral." : "The posting contains few terms that match the candidate's verified technical skills."} Role fit ${career}, skills ${technical}, experience ${experienceMatch}.`;
  return { status: "ranked", rank_score: score, rank_verdict: verdict(score), rank_date: today, rank_method: "rules", rank_model: RANK_MODEL,
    rank_focus: aiEngineering ? "ai_engineering" : "other", rank_eligibility: veto && !screen ? "FAIL" : "UNKNOWN",
    rank_location: "FLAG", rank_veto: veto, coding_screen: screen, rank_note: evidence, skip_reason: null, rank_degree_version: DEGREE_RULES_VERSION };
}

/** Last resort when no posting text can be fetched: score the title and company alone, capped below "Strong Fit". */
export function titleRank(job: RankJob, applicant: Applicant | null, now: Date): RankChange {
  const today = now.toISOString().slice(0, 10);
  const ranked = rankPosting(job, job.title, applicant, today);
  const score = Math.min(74, Number(ranked.rank_score));
  return { ...ranked, rank_score: score, rank_verdict: verdict(score), rank_method: "title", rank_checked_at: now.toISOString(), rank_lookup_version: LOOKUP_VERSION,
    rank_note: `Ranked from the title only because the posting text could not be fetched. Open the source to check the details. ${String(ranked.rank_note).split(" ").slice(-9).join(" ")}` };
}

async function lookupRank(job: RankJob, options: RankOptions, applicant: Applicant | null, signal: AbortSignal, gates: ReturnType<typeof rankGates>, now: Date): Promise<RankChange> {
  const today = now.toISOString().slice(0, 10);
  // A saved excerpt (a feed's few-hundred-character summary) scores far below the full posting, so look the full text up.
  const thinSaved = !job.description || job.description.length < THIN_TEXT;
  const official = thinSaved ? await (options.posting ?? buildRankPosting)(job) : null;
  signal.throwIfAborted();
  const employerText = official?.descriptionKind === "full" ? official.description : null;
  if (official?.status === "closed") return { status: "expired", skip_reason: "Employer confirmed the posting is closed" };
  const longer = (a?: string | null, b?: string | null) => (b && b.length > (a?.length ?? 0) ? b : a ?? null);
  const found = longer(job.description, employerText);
  const publicPage = found && found.length >= THIN_TEXT ? null : await (options.publicPosting ?? readPublicPosting)(official?.postingUrl ?? job.postingUrl ?? job.url, job.title, signal);
  signal.throwIfAborted();
  if (publicPage?.status === "closed") return { status: "expired", skip_reason: "The original posting returned a closed-link response" };
  const body = longer(found, publicPage?.description);
  if (!body) return titleRank(job, applicant, now);
  const posted = day(publicPage?.posted) ?? job.posted;
  const deadline = day(publicPage?.deadline) ?? job.deadline;
  if (expired(deadline, today)) return { status: "expired", deadline, skip_reason: "Application deadline passed" };
  if (gates.stale({ ...job, posted }) && !isLive(job)) return { status: "stale", posted, skip_reason: "Outside the freshness window" };
  return { ...rankPosting(job, body, applicant, today), posted, deadline: deadline ?? undefined, rank_checked_at: now.toISOString(), rank_lookup_version: LOOKUP_VERSION,
    full_description: body, description_source: job.descriptionSource ?? official?.descriptionSource ?? publicPage?.url ?? job.url,
    location: official?.location ?? job.location ?? undefined, pay: official?.pay ?? job.pay ?? undefined,
    posting_url: official?.postingUrl ?? job.postingUrl ?? undefined, apply_url: official?.applyUrl ?? job.applyUrl ?? undefined,
    workplace: official?.workplace ?? job.workplace ?? undefined };
}

export async function rankNewJobs(options: RankOptions) {
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const gates = rankGates(options.directory, now);
  const profile = options.applicant === undefined ? loadApplicant() : null;
  const applicant = options.applicant ?? (profile && !profile.isExample ? profile.applicant : null);
  const tracker = parseCsv(readOptional(join(options.directory, "job_search_tracker.csv")));
  const tracked = new Set(tracker.map((entry) => roleKey(entry.company ?? "", entry.role ?? "")));
  const candidates: RankJob[] = [];
  const gateChanges = new Map<string, RankChange>();
  const counts = { ranked: 0, stale: 0, skipped: 0, expired: 0, needs_review: 0, new: 0, title_only: 0 };
  for (const [key, raw] of Object.entries(options.seen)) {
    const row = record(raw);
    // Title-only scores are retried now and then in case the posting text becomes available. Old "needs review" rows get a title score.
    const titleOnly = row.status === "ranked" && row.rank_method === "title" && !row.full_description;
    // Scored from an excerpt: look up the full posting once (per lookup version) while it is still young enough to list.
    const thinRules = row.status === "ranked" && row.rank_method === "rules" && String(row.full_description ?? "").length < THIN_TEXT &&
      row.rank_lookup_version !== LOOKUP_VERSION && ageDays({ posted: day(row.posted), first_seen: day(row.first_seen) ?? "" }, now) <= MAX_POSTING_AGE_DAYS;
    if (row.status !== "new" && row.status !== "needs_review" && !titleOnly && !thinRules) continue;
    if (titleOnly && row.rank_lookup_version === LOOKUP_VERSION && now.getTime() - Date.parse(String(row.rank_checked_at)) < RETRY_AFTER_MS) continue;
    const job = readJob(key, row);
    if (!job) continue;
    if (thinRules) { candidates.push(job); continue; }
    if (tracked.has(roleKey(job.company, job.title))) gateChanges.set(key, { status: "skipped", skip_reason: "Already in the application tracker" });
    else if (gates.screened(job)) gateChanges.set(key, { status: "skipped", skip_reason: "LeetCode-style screen" });
    else if (expired(job.deadline, today)) gateChanges.set(key, { status: "expired", skip_reason: "Application deadline passed" });
    else if (gates.stale(job) && !isLive(job)) gateChanges.set(key, { status: "stale", skip_reason: "Outside the freshness window" });
    else candidates.push(job);
  }
  // Scores from an older formula are recomputed from the text already saved, with no network lookups.
  const rescored = new Map<string, RankChange>();
  for (const [key, raw] of Object.entries(options.seen)) {
    const row = record(raw);
    if (row.status !== "ranked" || (row.rank_method !== "rules" && row.rank_method !== "title") || row.rank_model === RANK_MODEL) continue;
    const job = readJob(key, row);
    if (!job) continue;
    const body = text(row.full_description, 80_000);
    if (row.rank_method === "rules" && !body) continue;
    const change = row.rank_method === "title" ? { ...titleRank(job, applicant, now), rank_checked_at: row.rank_checked_at as string | undefined, rank_lookup_version: row.rank_lookup_version as number | undefined }
      : rankPosting(job, body!, applicant, today);
    rescored.set(key, { ...change, rank_date: String(row.rank_date ?? today), posted: undefined });
  }
  // The graduate-only rule covers every ranked posting, however it was scored (rules, AI search, a draft), once per rule version.
  const degree = new Map<string, RankChange>();
  for (const [key, raw] of Object.entries(options.seen)) {
    const row = record(raw);
    if (row.status !== "ranked" || row.rank_degree_version === DEGREE_RULES_VERSION || rescored.has(key)) continue;
    const reason = row.veto_override === true || row.rank_veto ? null : graduateOnly(String(row.title ?? ""), text(row.full_description, 80_000) ?? text(row.description, 80_000));
    degree.set(key, reason ? { status: "ranked", rank_veto: reason, rank_eligibility: "FAIL", rank_degree_version: DEGREE_RULES_VERSION, recheck: true }
      : { status: "ranked", rank_degree_version: DEGREE_RULES_VERSION, recheck: true });
  }
  if (degree.size) options.save(degree);
  candidates.sort((a, b) => (b.posted ?? b.first_seen).localeCompare(a.posted ?? a.first_seen));
  const remaining = new Set(Object.entries(options.seen).filter(([, value]) => record(value).status === "new").map(([key]) => key));
  const save = (changes: Map<string, RankChange>) => {
    options.signal.throwIfAborted();
    const saved = options.save(changes);
    for (const change of saved) { counts[change.status]++; if (change.rank_method === "title") counts.title_only++; }
    for (const key of changes.keys()) remaining.delete(key);
  };
  if (gateChanges.size) save(gateChanges);
  if (rescored.size) options.save(rescored);
  const timeout = AbortSignal.timeout(RANK_RUN_MS);
  const signal = AbortSignal.any([options.signal, timeout]);
  let done = 0, next = 0;
  const buffer = new Map<string, RankChange>();
  const flush = () => { if (!buffer.size) return; const changes = new Map(buffer); buffer.clear(); save(changes); };
  /** One posting, with a hard deadline: some network calls cannot be aborted and would otherwise hold the whole run. */
  async function lookup(job: RankJob): Promise<RankChange | null> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(options.lookupMs ?? LOOKUP_DEADLINE_MS)]);
    const gone = new Promise<never>((_, reject) => {
      const stop = () => reject(limit.reason ?? new Error("Lookup timed out"));
      if (limit.aborted) stop(); else limit.addEventListener("abort", stop, { once: true });
    });
    try { return await Promise.race([lookupRank(job, options, applicant, limit, gates, now), gone]); }
    catch {
      if (signal.aborted) return null; // the run was cancelled or ran out of time: leave this posting for next time
      // This posting alone failed or was too slow: score what is saved (even a short excerpt beats the title), else the title.
      return job.description ? { ...rankPosting(job, job.description, applicant, today), rank_checked_at: now.toISOString(), rank_lookup_version: LOOKUP_VERSION }
        : titleRank(job, applicant, now);
    }
  }
  async function worker() {
    while (!signal.aborted) {
      const job = candidates[next++];
      if (!job) return;
      const change = await lookup(job);
      if (signal.aborted && !change) return;
      if (change) buffer.set(job.key, change);
      done++;
      if (buffer.size >= LOOKUP_CONCURRENCY) { flush(); options.progress(done, candidates.length, `Checking postings · ${counts.ranked} scores saved`); }
    }
  }
  options.progress(0, candidates.length, "Checking postings · 0 scores saved");
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, candidates.length) }, worker));
  if (!options.signal.aborted) flush();
  options.progress(done, candidates.length, `${counts.ranked} scored · ${counts.title_only} from the title only`);
  return { ...counts, rescored: rescored.size, waiting: remaining.size, timedOut: timeout.aborted,
    graduateOnly: [...degree.values(), ...rescored.values()].filter((change) => typeof change.rank_veto === "string" && /graduate|Title names/.test(change.rank_veto)).length };
}

/**
 * Postings no feed covers (LinkedIn and AI-search finds) cannot prove they are still open, so a few are re-opened each run.
 * Closed ones are retired. Open ones are marked live, and a stale one that is still open goes back to be scored.
 */
export async function recheckPostings(options: RankOptions & { limit?: number }) {
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const candidates: Array<{ job: RankJob; stale: boolean; status: RankChange["status"] }> = [];
  for (const [key, raw] of Object.entries(options.seen)) {
    const row = record(raw);
    if (row.source_type === "discovery") continue;
    // Closed for age or a past fit call, not for a hard rule: if it is still open it goes back to be scored.
    const stale = (row.status === "stale" || row.status === "skipped") && /freshness window|open >|lower fit|not in ai-engineering scope|pre-rank screen/i.test(String(row.skip_reason ?? ""));
    if (!stale && row.status !== "ranked") continue;
    // Only postings still inside the age limit are worth checking; older ones stay closed.
    if (!day(row.posted) && !day(row.first_seen)) continue;
    if (ageDays({ posted: day(row.posted), first_seen: day(row.first_seen) ?? "" }, now) > MAX_POSTING_AGE_DAYS) continue;
    const checked = Date.parse(String(row.verified_live_at ?? row.closed_check_at ?? ""));
    if (Number.isFinite(checked) && now.getTime() - checked < RECHECK_EVERY_MS) continue;
    const job = readJob(key, row);
    if (job) candidates.push({ job, stale, status: row.status as RankChange["status"] });
  }
  // Highest scores first: the postings most worth keeping are checked before the rest.
  candidates.sort((a, b) => (Number(options.seen[b.job.key] && record(options.seen[b.job.key]).rank_score) || 0) - (Number(options.seen[a.job.key] && record(options.seen[a.job.key]).rank_score) || 0) || b.job.first_seen.localeCompare(a.job.first_seen));
  const batch = candidates.slice(0, options.limit ?? RECHECK_LIMIT);
  const counts = { checked: 0, closed: 0, live: 0, revived: 0 };
  const changes = new Map<string, RankChange>();
  let next = 0;
  async function worker() {
    while (!options.signal.aborted) {
      const entry = batch[next++];
      if (!entry) return;
      const limit = AbortSignal.any([options.signal, AbortSignal.timeout(options.lookupMs ?? LOOKUP_DEADLINE_MS)]);
      const gone = new Promise<never>((_, reject) => { limit.addEventListener("abort", () => reject(limit.reason ?? new Error("timed out")), { once: true }); });
      try {
        const verdict = await Promise.race([(async () => {
          const official = await (options.posting ?? buildRankPosting)(entry.job);
          if (official?.status === "closed") return "closed" as const;
          const page = await (options.publicPosting ?? readPublicPosting)(official?.postingUrl ?? entry.job.postingUrl ?? entry.job.url, entry.job.title, limit);
          if (page?.status === "closed") return "closed" as const;
          return official?.status === "verified" || page?.status === "open" ? "open" as const : "unknown" as const;
        })(), gone]);
        counts.checked++;
        if (verdict === "closed") { counts.closed++; changes.set(entry.job.key, { status: "expired", skip_reason: "The posting is closed", recheck: true }); }
        else if (verdict === "open") {
          counts.live++;
          if (entry.stale) { counts.revived++; changes.set(entry.job.key, { status: "new", skip_reason: null, verified_live_at: today, recheck: true }); }
          else changes.set(entry.job.key, { status: "ranked", verified_live_at: today, recheck: true });
        } else changes.set(entry.job.key, { status: entry.status, closed_check_at: today, recheck: true });
      } catch { if (options.signal.aborted) return; changes.set(entry.job.key, { status: entry.status, closed_check_at: today, recheck: true }); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, batch.length) }, worker));
  if (changes.size && !options.signal.aborted) options.save(changes);
  return { ...counts, waiting: Math.max(0, candidates.length - batch.length) };
}
