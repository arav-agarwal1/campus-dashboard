import type { Applicant } from "./types";

export type Focus = "ai_engineering" | "ai_solutions" | "data" | "sports" | "fintech" | "product" | "consulting" | "vision" | "software" | "co_op";
type State = "matches" | "conflict" | "unknown" | "not_applicable";
type Check = { state: State; profile: string | null; posting: string | null; detail: string; alternatives?: string[] };
export type JobFit = { focus: Focus[]; graduation: Check; coOp: Check };

import { MONTHS } from "./profile-fields";
const monthWord = "\\b(?:" + MONTHS.map((month) => month.length > 3 ? `${month.slice(0, 3)}(?:${month.slice(3)})?` : month).join("|") + ")\\.?";
const monthYear = `(${monthWord}\\s+20\\d{2})`;
const coOpTerm = /\bco[-‐– ]?op\b|\bcooperative education\b/i;

function monthIndex(month: string) {
  return MONTHS.findIndex((name) => name.slice(0, 3).toLowerCase() === month.slice(0, 3).toLowerCase());
}

function period(text: string) {
  const match = new RegExp(`^(${monthWord})\\s+(20\\d{2})$`, "i").exec(text);
  if (!match) return null;
  const index = monthIndex(match[1]!);
  return Number(match[2]) * 12 + index;
}

function dateMonth(date: string) {
  const [year, month] = date.split("-").map(Number);
  return year! * 12 + month! - 1;
}

const envList = (value: string | undefined) => (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
/**
 * The expected graduation the candidate states by default (GRADUATION_DATE in .env, "Month YYYY"), and the dates they may
 * choose to state for one application whose graduation window excludes it (GRADUATION_ALTERNATIVES, comma-separated).
 * The web build receives the same values through Vite's define (web/vite.config.ts). The fallbacks are example values.
 */
export const DEFAULT_GRADUATION = process.env.GRADUATION_DATE?.trim() || "December 2029";
export const GRAD_ALTERNATIVES = envList(process.env.GRADUATION_ALTERNATIVES).length ? envList(process.env.GRADUATION_ALTERNATIVES) : ["May 2028", "December 2028"];

const SEASON: Record<string, number> = { spring: 4, summer: 7, fall: 11, autumn: 11, winter: 11 }; // May, Aug, Dec, Dec
const term = `((?:${monthWord}|spring|summer|fall|autumn|winter)\\s+20\\d{2})`;

function termMonth(text: string): number | null {
  const m = /^(spring|summer|fall|autumn|winter)\s+(20\d{2})$/i.exec(text.trim());
  if (m) return Number(m[2]) * 12 + SEASON[m[1]!.toLowerCase()]!;
  return period(text.trim());
}

/**
 * The graduation window a posting (or a drafter's skip reason) states, e.g. "graduating between December 2027 and
 * June 2028" or "graduation between spring 2027 and summer 2028". Seasons count generously (summer = through August).
 */
export function graduationWindow(text: string): { first: number; last: number; quote: string } | null {
  const re = new RegExp(`\\b(?:graduat(?:e|es|ing|ion)(?: date)?|grad(?:uation)? date)\\b[^.;]{0,40}?(?:between|from)\\s+${term}\\s*(?:and|to|through|[-–—])\\s*${term}`, "i");
  const m = re.exec(text)
    ?? new RegExp(`\\bgraduat\\w*(?: date)?[^.;]{0,30}?${term}\\s*(?:[-–—]|to|through)\\s*${term}`, "i").exec(text)
    ?? new RegExp(`${term}\\s*[-–—]\\s*${term}\\s+(?:graduat|grad)`, "i").exec(text);
  if (!m) {
    // Open-ended deadlines: "degree awarded before July 2028", "graduating by May 2028".
    const by = new RegExp(`\\b(?:graduat\\w*|degree (?:awarded|completed|conferred))[^.;]{0,30}?\\b(before|by|no later than)\\s+${term}`, "i").exec(text);
    const last = by ? termMonth(by[2]!) : null;
    return by && last != null ? { first: 0, last: by[1]!.toLowerCase() === "before" ? last - 1 : last, quote: by[0] } : null;
  }
  const first = termMonth(m[1]!), last = termMonth(m[2]!);
  return first != null && last != null && first <= last ? { first, last, quote: m[0] } : null;
}

/** Which alternative graduation dates fall inside a stated window. With no parsable window, every option is offered for review. */
export function fittingGradDates(text: string): { options: string[]; window: string | null } {
  const w = graduationWindow(text);
  if (!w) return { options: GRAD_ALTERNATIVES, window: null };
  return { options: GRAD_ALTERNATIVES.filter((d) => { const m = period(d); return m != null && m >= w.first && m <= w.last; }), window: w.quote };
}

export function graduationRetry(posting?: string | null, note?: string | null) {
  const dates = [DEFAULT_GRADUATION, ...GRAD_ALTERNATIVES];
  const window = graduationWindow(posting ?? "") ?? graduationWindow(note ?? "");
  if (!window) return { options: dates, window: null, showSkipped: /graduat\w*|class of 20\d{2}/i.test(note ?? "") };
  const options = dates.filter((date) => {
    const month = period(date);
    return month != null && month >= window.first && month <= window.last;
  });
  return { options, window: window.quote, showSkipped: !options.includes(DEFAULT_GRADUATION) && options.length > 0 };
}

function graduationCheck(text: string, applicant: Applicant | null): Check {
  const edu = applicant?.education;
  const expected = edu?.gradMonth && edu.gradYear ? `${edu.gradMonth} ${edu.gradYear}` : null;
  const profileMonth = expected ? period(expected) : null;
  const w = graduationWindow(text);
  if (!w) return { state: "unknown", profile: expected, posting: null, detail: "No explicit graduation window found in the saved posting." };
  const range = [w.quote];
  const first = w.first, last = w.last;
  if (profileMonth == null) return { state: "unknown", profile: expected, posting: range[0], detail: "Add your expected graduation month and year in Application profile." };
  const matches = profileMonth >= first && profileMonth <= last;
  const alternatives = matches ? undefined : GRAD_ALTERNATIVES.filter((d) => { const m = period(d); return m != null && m >= first && m <= last; });
  if (!matches) return { state: "conflict", profile: expected, posting: range[0], alternatives,
    detail: alternatives?.length ? `Your expected graduation falls outside this window. ${alternatives.join(" or ")} would fit.` : `Your expected graduation falls outside this window, and neither ${GRAD_ALTERNATIVES.join(" nor ")} fits it.` };
  return { state: matches ? "matches" : "conflict", profile: expected, posting: range[0], detail: matches ? "Your expected graduation is within this window." : "Your expected graduation falls outside this window." };
}

function coOpCheck(title: string, text: string, applicant: Applicant | null): Check {
  const preference = applicant?.coOpAvailableFrom;
  const earliest = preference && /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(preference) ? preference : null;
  const advertisedCoOp = coOpTerm.test(title) || coOpTerm.test(text);
  if (!advertisedCoOp) return { state: "not_applicable", profile: earliest, posting: null, detail: "The saved posting does not mention a co-op." };
  const start = new RegExp(`\\b(?:start date|start(?:s|ing)? in|begins? in)\\s*:?\\s*${monthYear}`, "i").exec(coOpTerm.test(title) ? text : text.split(/[.;\n]/).filter((part) => coOpTerm.test(part)).join(" "));
  if (!start) return { state: "unknown", profile: earliest, posting: null, detail: "A co-op is mentioned. Check its start date and whether it is required." };
  const posting = start[0];
  if (!earliest) return { state: "unknown", profile: earliest, posting, detail: "Add the earliest date you can start a co-op." };
  const startMonth = period(start[1]!)!;
  const earliestMonth = dateMonth(earliest);
  if (!coOpTerm.test(title) || (startMonth === earliestMonth && !earliest.endsWith("-01"))) {
    return { state: "unknown", profile: earliest, posting, detail: "Check the exact start day and whether this is a co-op position." };
  }
  const matches = startMonth >= earliestMonth;
  return { state: matches ? "matches" : "conflict", profile: earliest, posting, detail: matches ? "The posted start month fits your co-op availability." : "The posted start month is before your co-op availability." };
}

/** Title patterns for each focus in the profile (search-queries.md priorities). A posting can have several. */
const FOCUS_RULES: [Focus, RegExp][] = [
  ["ai_solutions", /\b(?:ai|genai|generative ai)\b.*\b(?:solutions?|enablement|adoption|productivity|transformation|automation|strategy|program|deployment)\b|\b(?:solutions?|forward[- ]deployed|automation|enablement)\b.*\b(?:ai|genai)\b|forward[- ]deployed|workflow automation|prompt engineer/i],
  ["data", /\bdata\b|analytics|\banalyst\b|databricks|business intelligence|\bbi\b|quantitative/i],
  ["sports", /\bsports?\b|athlet|basketball|baseball|soccer|hockey|\b(?:nfl|nba|mlb|nhl|mls|wnba|ncaa)\b/i],
  ["fintech", /fintech|\bfinanc|payments?|lending|credit|underwriting|banking|trading|\brisk\b|wealth|insurance/i],
  ["product", /\bproduct (?:manag|owner|analyst|strategy)|\bapm\b|program manag|\btpm\b|strategy (?:&|and) operations|biz ?ops/i],
  ["consulting", /\bconsult(?:ant|ing|ancy)\b|client advisory|technology advisory|management advisory|\badvisory\b/i],
  ["software", /\bsoftware\b|\bdeveloper\b|\btechnology (?:intern|summer|group|program)|application (?:developer|engineer)|systems engineer|\bquant developer|\bux\b/i],
  ["co_op", /\bco[-‐– ]?op\b/i],
  ["vision", /computer vision|\bvision\b|\bocr\b|document (?:ai|intelligence|processing)|multimodal|image/i],
];
const SPORTS_COMPANY = /\bsports?\b|athletic|\b(?:nfl|nba|mlb|nhl|mls|wnba|ncaa|espn|fanatics|draftkings|fanduel|hudl|catapult|sportradar|genius sports)\b/i;

export function explainJobFit(job: { title: string; company?: string; description: string | null; ai_engineering: boolean }, applicant: Applicant | null): JobFit {
  const { title } = job;
  const text = (job.description ?? "").replace(/\s+/g, " ");
  const focus: Focus[] = [];
  if (job.ai_engineering || /\b(?:ai|ml|llm|genai|machine learning|deep learning|artificial intelligence|agents?|agentic|inference)\b|ai-native/i.test(title)) focus.push("ai_engineering");
  for (const [key, re] of FOCUS_RULES) if (re.test(title) || (key === "sports" && SPORTS_COMPANY.test(job.company ?? ""))) focus.push(key);
  return { focus, graduation: graduationCheck(text, applicant), coOp: coOpCheck(title, text, applicant) };
}
