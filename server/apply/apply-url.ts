// Resolve employer destinations and retrieve posting text through public ATS APIs.
import { db } from "../db";

db.exec(`CREATE TABLE IF NOT EXISTS job_posting_cache (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, checked_at INTEGER NOT NULL
);`);

const BOARD_HOSTS = /(^|\.)(jobright\.ai|linkedin\.com|indeed\.com|adzuna\.[a-z.]+|whatjobs\.com|glassdoor\.com|ziprecruiter\.com|simplyhired\.com|handshake\.com|joinhandshake\.com|wellfound\.com|github\.com|freehire\.dev|simplify\.jobs|levels\.fyi|landed\.jobs|remjobs\.works)$/i;

function webUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export const isJobBoard = (url: string) => BOARD_HOSTS.test(webUrl(url)?.hostname ?? "");

/**
 * A Workday requisition is named by its tenant and number, not by the career-site board, locale or "-1" repost suffix:
 * `/MarvellCareers/job/Santa-Clara-CA/Title_2605582-1` and `/en-US/marvellcareers2/job/Santa-Clara-CA/Title_2605582` are one job.
 */
function workdayRef(url: URL) {
  const tenant = url.hostname.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i)?.[1];
  if (!tenant) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.includes("job")) return null;
  while (/^apply(?:manually)?$/i.test(parts.at(-1) ?? "")) parts.pop();
  const id = parts.at(-1)?.match(/_([A-Za-z0-9][A-Za-z0-9-]*)$/)?.[1];
  if (!id) return null;
  const base = id.replace(/-\d{1,2}$/, "");
  return { tenant: tenant.toLowerCase(), id: (base.length >= 4 ? base : id).toLowerCase() };
}

export function postingIdentity(value: string) {
  const url = webUrl(value);
  if (!url) return "";
  const ats = atsRef(value);
  if (ats) return `${ats.ats}:${ats.eu ? "eu:" : ""}${ats.board.toLowerCase()}:${ats.id.toLowerCase()}`;
  const workday = workdayRef(url);
  if (workday) return `workday:${workday.tenant}:${workday.id}`;
  for (const key of [...url.searchParams.keys()]) if (/^(utm_\w+|gh_src|lever-source|source|ref|trackingId|trk)$/i.test(key)) url.searchParams.delete(key);
  url.hash = "";
  url.searchParams.sort();
  return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}${url.search}`;
}

export function formUrl(url: string) {
  const u = webUrl(url);
  const ref = atsRef(url);
  if (u && ref && ref.ats !== "greenhouse") u.pathname = `/${ref.board}/${ref.id}/${ref.ats === "lever" ? "apply" : "application"}`;
  return u?.toString() ?? url;
}

export function slugGuesses(company: string) {
  const base = company.toLowerCase().replace(/\(.*?\)/g, " ").replace(/&/g, " and ")
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|plc|gmbh|the)\b\.?/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
  if (!base) return [];
  const words = base.split(" ");
  const trimmed = words.filter((w) => !/^(technologies|technology|labs|ai|group|holdings|systems|software|solutions|health|inc)$/.test(w));
  return [...new Set([words.join(""), words.join("-"), trimmed.join(""), trimmed[0] ?? ""].filter((s) => s.length >= 2))].slice(0, 4);
}

const norm = (s: string) => s.toLowerCase().replace(/\bnew york city\b/g, "new york").replace(/[^a-z0-9]+/g, " ").trim();
const tokens = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 1 && !/^(the|and|of|for|to|in|at|a)$/.test(w)));

export function titleScore(wanted: string, candidate: string) {
  const a = tokens(wanted), b = tokens(candidate);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.max(a.size, b.size);
}

type UrlTitle = { title: string; url: string };

export function bestMatch(title: string, postings: UrlTitle[], min = 0.6): UrlTitle | null {
  let best: UrlTitle | null = null, bestScore = 0, tied = false;
  for (const p of postings) {
    const s = titleScore(title, p.title);
    if (s < min || !s) continue;
    if (s > bestScore) { best = p; bestScore = s; tied = false; }
    else if (s === bestScore && p.url !== best?.url) tied = true;
  }
  return tied ? null : best;
}

type Ats = "greenhouse" | "lever" | "ashby";
type AtsRef = { ats: Ats; board: string; id: string; eu: boolean };

function atsRef(value: string): AtsRef | null {
  const url = webUrl(value);
  if (!url) return null;
  const [board, second, third] = url.pathname.split("/").filter(Boolean);
  if (!board || !/^[a-z0-9_-][a-z0-9_.-]{0,99}$/i.test(board)) return null;
  const host = url.hostname;
  if (["boards.greenhouse.io", "job-boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"].includes(host)) {
    if (second === "jobs" && /^\d+$/.test(third ?? "")) return { ats: "greenhouse", board, id: third, eu: host.includes(".eu.") };
    return null;
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(second ?? "")) return null;
  if (host === "jobs.lever.co" || host === "jobs.eu.lever.co") return { ats: "lever", board, id: second, eu: host.includes(".eu.") };
  if (host === "jobs.ashbyhq.com") return { ats: "ashby", board, id: second, eu: false };
  return null;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•" };
function decode(value: string) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, entity: string) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? original;
    const hex = entity[1]?.toLowerCase() === "x";
    const point = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : original;
  });
}

const clean = (value: unknown, max = 80_000) => typeof value === "string" ? value.trim().slice(0, max) || null : null;

export function postingText(value: unknown) {
  const text = clean(value);
  if (!text) return null;
  // Greenhouse encodes HTML in entity form. Strip tags before rendering as text.
  const html = /&lt;\/?(?:p|div|ul|li|h[1-6])\b/i.test(text) ? decode(text) : text;
  return clean(decode(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<\/(?:p|div|h[1-6]|li|ul|ol|tr)>|<br\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/[^\S\r\n]+/g, " ")
    .replace(/ *\r?\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")));
}

export type PayDetails = { min?: number; max?: number; currency?: string; period?: string; source?: string };
export type PostingInput = {
  url: string; company: string; title: string; location?: string | null; pay?: string | null; description?: string | null;
  postingUrl?: string | null; applyUrl?: string | null; descriptionSource?: string | null;
  locations?: string[]; workplace?: string | null; remoteRegion?: string | null; payDetails?: PayDetails | null;
  sourceEditedAt?: string | null; sourceStatus?: PostingDetail["status"];
  manual?: boolean; deadline?: string | null; descriptionIsExcerpt?: boolean;
};
export type PostingDetail = {
  discoveryUrl: string; postingUrl: string | null; applyUrl: string | null; route: "employer" | "listing" | "manual";
  status: "verified" | "unverified" | "closed"; checkedAt: string | null;
  description: string | null; descriptionSource: string | null; location: string | null; pay: string | null;
  locations: string[]; workplace: string | null; remoteRegion: string | null; payDetails: PayDetails | null;
  deadline: string | null; descriptionKind: "full" | "excerpt" | "unavailable";
  compensation?: { label: string | null; location: string | null; pay: PayDetails }[];
};
type EmployerPosting = {
  title: string; url: string; applyUrl?: string; description?: string | null; locations: string[]; workplace?: string | null;
  pay?: string | null; payDetails?: PayDetails | null; compensation?: PostingDetail["compensation"];
};

const strings = (values: unknown[]) => [...new Set(values.map((v) => clean(v, 500)).filter((v): v is string => !!v))];

export function exactPosting(title: string, location: string | null | undefined, postings: EmployerPosting[]) {
  if (!location) return null;
  const places = location.split(/\s*[·;]\s*/).map(norm).filter(Boolean);
  const candidates = postings.filter((p) => norm(p.title) === norm(title) && p.locations.some((place) => places.includes(norm(place))));
  const unique = new Map(candidates.map((p) => [p.url, p]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}

const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
function payRange(min: unknown, max: unknown, currency: unknown, period: unknown, source: string): PayDetails | null {
  const lo = finite(min), hi = finite(max);
  if ((lo === undefined && hi === undefined) || (lo !== undefined && hi !== undefined && hi < lo)) return null;
  return { min: lo, max: hi, currency: clean(currency, 12) ?? undefined, period: clean(period, 32) ?? undefined, source };
}

function displayPay(pay: PayDetails | null) {
  if (!pay) return null;
  const fmt = (n: number | undefined) => n?.toLocaleString("en-US");
  const nums = pay.min !== undefined && pay.max !== undefined && pay.min !== pay.max ? `${fmt(pay.min)}–${fmt(pay.max)}` : fmt(pay.min ?? pay.max);
  return [pay.currency, nums, pay.period && `/ ${pay.period.toLowerCase()}`].filter(Boolean).join(" ");
}

function greenhouse(job: any): EmployerPosting | null {
  const url = webUrl(job?.absolute_url)?.toString();
  const title = clean(job?.title, 500);
  if (!url || !title) return null;
  const compensation = (Array.isArray(job.pay_input_ranges) ? job.pay_input_ranges : []).flatMap((range: any) => {
    const pay = payRange(finite(range?.min_cents) === undefined ? undefined : range.min_cents / 100,
      finite(range?.max_cents) === undefined ? undefined : range.max_cents / 100, range?.currency_type, range?.interval, url);
    return pay ? [{ label: clean(range?.title, 500), location: clean(range?.location, 500), pay }] : [];
  });
  const payDetails = compensation.length === 1 ? compensation[0].pay : null;
  return { title, url, applyUrl: url, description: postingText(job.content), locations: strings([job.location?.name]),
    pay: displayPay(payDetails), payDetails, compensation };
}

function lever(job: any): EmployerPosting | null {
  const url = webUrl(job?.hostedUrl)?.toString();
  const title = clean(job?.text, 500);
  if (!url || !title) return null;
  const payDetails = payRange(job.salaryRange?.min, job.salaryRange?.max, job.salaryRange?.currency, job.salaryRange?.interval, url);
  const sections = Array.isArray(job.lists) ? job.lists.map((entry: any) => [clean(entry?.text), postingText(entry?.content)].filter(Boolean).join("\n")) : [];
  const description = [clean(job.descriptionPlain) ?? postingText(job.description), ...sections, clean(job.additionalPlain) ?? postingText(job.additional)].filter(Boolean).join("\n\n");
  return { title, url, applyUrl: webUrl(job.applyUrl)?.toString() ?? formUrl(url), description: clean(description),
    locations: strings([job.categories?.location, ...(Array.isArray(job.categories?.allLocations) ? job.categories.allLocations : [])]),
    workplace: clean(job.workplaceType, 100), pay: displayPay(payDetails), payDetails };
}

function ashby(job: any): EmployerPosting | null {
  const url = webUrl(job?.jobUrl)?.toString();
  const title = clean(job?.title, 500);
  if (!url || !title || job.isListed === false) return null;
  const compensation = (Array.isArray(job.compensation?.summaryComponents) ? job.compensation.summaryComponents : []).flatMap((range: any) => {
    const pay = payRange(range?.minValue, range?.maxValue, range?.currencyCode, range?.interval, url);
    return pay ? [{ label: clean(range?.compensationType, 500), location: clean(range?.location, 500), pay }] : [];
  });
  return { title, url, applyUrl: webUrl(job.applyUrl)?.toString() ?? formUrl(url),
    description: clean(job.descriptionPlain) ?? postingText(job.descriptionHtml),
    locations: strings([job.location, ...(Array.isArray(job.secondaryLocations) ? job.secondaryLocations.map((place: any) => place?.location) : [])]),
    workplace: clean(job.workplaceType, 100) ?? (job.isRemote === true ? "Remote" : null),
    pay: clean(job.compensation?.compensationTierSummary, 500) ?? displayPay(compensation.length === 1 ? compensation[0].pay : null),
    payDetails: compensation.length === 1 ? compensation[0].pay : null, compensation };
}

function apiBase(ref: Pick<AtsRef, "ats" | "board" | "eu">) {
  const board = encodeURIComponent(ref.board);
  if (ref.ats === "greenhouse") return `https://boards-api${ref.eu ? ".eu" : ""}.greenhouse.io/v1/boards/${board}/jobs`;
  if (ref.ats === "lever") return `https://api${ref.eu ? ".eu" : ""}.lever.co/v0/postings/${board}`;
  return `https://api.ashbyhq.com/posting-api/job-board/${board}`;
}

async function request(url: string, fetcher: typeof fetch) {
  try {
    const r = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(4000), headers: { accept: "application/json" } });
    if (!r.ok) return { code: r.status, body: null };
    const body = await r.json();
    return { code: r.status, body };
  } catch { return { code: 0, body: null }; }
}

async function detail(ref: AtsRef, fetcher: typeof fetch) {
  const base = apiBase(ref);
  if (ref.ats === "ashby") {
    const { body } = await request(`${base}?includeCompensation=true`, fetcher);
    const job = Array.isArray(body?.jobs) ? body.jobs.find((entry: any) => atsRef(entry?.jobUrl)?.id === ref.id) : null;
    // Absence from Ashby's public board is not proof a direct/unlisted URL has closed.
    return { posting: ashby(job), closed: false };
  }
  const { body, code } = await request(`${base}/${ref.id}${ref.ats === "greenhouse" ? "?pay_transparency=true" : "?mode=json"}`, fetcher);
  const posting = ref.ats === "greenhouse" ? greenhouse(body) : lever(body);
  const matches = posting && (atsRef(posting.url)?.id === ref.id || (ref.ats === "greenhouse" && String(body?.id ?? "") === ref.id));
  return { posting: matches ? posting : null, closed: code === 404 || code === 410 };
}

async function board(ats: Ats, slug: string, fetcher: typeof fetch): Promise<EmployerPosting[]> {
  const base = apiBase({ ats, board: slug, eu: false });
  const { body } = await request(base + (ats === "lever" ? "?mode=json" : ""), fetcher);
  const rows = ats === "lever" ? body : body?.jobs;
  if (!Array.isArray(rows)) return [];
  const convert = ats === "greenhouse" ? greenhouse : ats === "lever" ? lever : ashby;
  return rows.flatMap((row) => {
    const posting = convert(row);
    return posting && atsRef(posting.url)?.board.toLowerCase() === slug.toLowerCase() ? [posting] : [];
  });
}

function withPosting(base: PostingDetail, posting: EmployerPosting): PostingDetail {
  return {
    ...base, route: "employer", status: "verified", postingUrl: posting.url, applyUrl: posting.applyUrl ?? formUrl(posting.url),
    description: posting.description ?? base.description, descriptionSource: posting.description ? posting.url : base.descriptionSource,
    descriptionKind: posting.description ? "full" : base.descriptionKind,
    location: posting.locations.length ? posting.locations.join(" · ") : base.location,
    locations: posting.locations.length ? posting.locations : base.locations, workplace: posting.workplace ?? base.workplace,
    pay: posting.pay ?? base.pay, payDetails: posting.payDetails ?? base.payDetails, compensation: posting.compensation,
  };
}

const employerUrl = (value: unknown) => {
  const url = webUrl(value);
  return url && !isJobBoard(url.toString()) ? url.toString() : null;
};

export async function buildPosting(job: PostingInput, fetcher: typeof fetch = fetch): Promise<PostingDetail> {
  const discoveryUrl = webUrl(job.url)?.toString() ?? "";
  const direct = employerUrl(discoveryUrl);
  const postingUrl = employerUrl(job.postingUrl) ?? direct;
  const linkedApply = employerUrl(job.applyUrl);
  const location = clean(job.location, 1000);
  const base: PostingDetail = {
    discoveryUrl, postingUrl, applyUrl: job.manual ? null : linkedApply ?? (postingUrl ? formUrl(postingUrl) : null),
    route: job.manual ? "manual" : linkedApply || postingUrl ? "employer" : "listing", status: "unverified", checkedAt: new Date().toISOString(),
    description: postingText(job.description), descriptionSource: job.descriptionSource ?? (job.description ? discoveryUrl : null),
    descriptionKind: job.description ? job.descriptionIsExcerpt ? "excerpt" : "full" : "unavailable",
    deadline: job.deadline ?? null,
    location, locations: strings([...(job.locations ?? []), ...(location ? location.split(" · ") : [])]),
    pay: clean(job.pay, 500), workplace: clean(job.workplace, 100), remoteRegion: clean(job.remoteRegion, 500), payDetails: job.payDetails ?? null,
  };
  if (job.sourceEditedAt) return {
    ...base, checkedAt: job.sourceEditedAt, status: job.sourceStatus ?? "unverified",
    postingUrl: discoveryUrl, applyUrl: job.sourceStatus === "closed" ? null : discoveryUrl,
    route: direct ? "employer" : "listing",
  };
  const ref = atsRef(postingUrl ?? "") ?? atsRef(linkedApply ?? "");
  if (ref && !job.manual) {
    const found = await detail(ref, fetcher);
    if (found.posting) return withPosting(base, found.posting);
    if (found.closed) return { ...base, status: "closed", applyUrl: null };
  }
  if (base.route !== "listing" || !location || !discoveryUrl) return base;

  // A board-derived suggestion needs an exact normalized title and stated location, with no competing requisition.
  // Use whole-company slugs here. Shortened guesses are too ambiguous to route an application.
  const company = job.company.toLowerCase().replace(/\(.*?\)/g, "").replace(/\b(inc|llc|ltd|corp|corporation|co|company|plc|gmbh)\b\.?/g, "").trim();
  const words = company.replace(/[^a-z0-9]+/g, " ").trim().split(" ");
  const slugs = [...new Set([words.join(""), words.join("-")])].filter((slug) => slug.length >= 2 && slug.length <= 100);
  const feeds = await Promise.all(slugs.flatMap((slug) => (["greenhouse", "lever", "ashby"] as const).map((ats) => board(ats, slug, fetcher))));
  const matched = exactPosting(job.title, location, feeds.flat());
  if (!matched) return base;
  const identified = atsRef(matched.url);
  if (!identified) return base;
  const result = await detail(identified, fetcher);
  if (result.closed) return base;
  return withPosting(base, result.posting ?? matched);
}

/** Read Workday's public detail for ranking, without guessing other requisitions or application links. */
export async function buildRankPosting(job: PostingInput, fetcher: typeof fetch = fetch): Promise<PostingDetail> {
  const waymoUrl = webUrl(job.postingUrl ?? job.url);
  const waymoId = waymoUrl?.hostname === "careers.withwaymo.com" ? waymoUrl.searchParams.get("gh_jid") : null;
  if (waymoId && /^\d+$/.test(waymoId) && !job.manual) {
    const official = await buildPosting({ ...job, postingUrl: `https://job-boards.greenhouse.io/waymo/jobs/${waymoId}` }, fetcher);
    if (official.status !== "unverified") return official;
  }
  const base = await buildPosting(job, fetcher);
  if (base.description || base.status === "closed" || job.manual) return base;
  const url = webUrl(base.postingUrl ?? base.applyUrl);
  const tenant = url?.hostname.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i)?.[1];
  const path = url?.pathname.match(/^\/(?:[a-z]{2}-[a-z]{2}\/)?([\w-]+)(\/job\/[^/]+(?:\/[^/]+)*?)\/?$/i);
  if (!url || !tenant || !path || url.port) return base;

  const [, site, jobPath] = path;
  const { body } = await request(`https://${url.hostname}/wday/cxs/${tenant}/${site}${jobPath}`, fetcher);
  const info = body?.jobPostingInfo;
  const description = postingText(info?.jobDescription);
  if (!clean(info?.title) || !description) return base;
  const locations = strings([info.location, ...(Array.isArray(info.additionalLocations) ? info.additionalLocations : [])]);
  return {
    ...base, status: "verified", description, descriptionKind: "full", descriptionSource: url.toString(),
    location: locations.join(" · ") || base.location, locations: locations.length ? locations : base.locations,
    workplace: clean(info.remoteType, 100) ?? base.workplace,
  };
}

const pending = new Map<string, Promise<PostingDetail>>();

export async function resolvePosting(job: PostingInput, refresh = false): Promise<PostingDetail> {
  // Keep fresh incoming source fields when a posting's saved data changes.
  const key = Bun.hash(JSON.stringify(job)).toString(16);
  const cached = db.query("SELECT value, checked_at FROM job_posting_cache WHERE key = ?").get(key) as { value: string; checked_at: number } | null;
  if (cached && !refresh) {
    const value = JSON.parse(cached.value) as PostingDetail;
    const ttl = value.status === "verified" ? 12 * 3600_000 : 20 * 60_000;
    if (Date.now() - cached.checked_at < ttl) return value;
  }
  const active = pending.get(key);
  if (active) return active;
  const work = buildPosting(job).then((result) => {
    // A temporary failure must not discard the last verified posting snapshot.
    const prior = cached ? JSON.parse(cached.value) as PostingDetail : null;
    const snapshot = result.status === "verified" ? result : {
      ...result, description: prior?.description ?? result.description,
      descriptionSource: prior?.descriptionSource ?? result.descriptionSource,
      descriptionKind: prior?.descriptionKind ?? result.descriptionKind,
      pay: prior?.pay ?? result.pay, payDetails: prior?.payDetails ?? result.payDetails,
      compensation: prior?.compensation ?? result.compensation,
    };
    db.query("INSERT OR REPLACE INTO job_posting_cache (key, value, checked_at) VALUES (?, ?, ?)").run(key, JSON.stringify(snapshot), Date.now());
    return snapshot;
  }).finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}

export async function resolveApplyUrl(job: PostingInput) {
  const d = await resolvePosting(job);
  return { url: d.applyUrl ?? d.postingUrl ?? d.discoveryUrl, source: d.applyUrl ? "employer" as const : "listing" as const,
    route: d.route, status: d.status, postingUrl: d.postingUrl, applyUrl: d.applyUrl };
}
