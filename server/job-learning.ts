/**
 * Learns which kinds of roles the user acts on. Roles they applied to (or asked the dashboard to prepare) count for a kind of role;
 * postings they removed from the feed count against it. The result nudges a posting's score by at most MAX_NUDGE points,
 * so it reorders similar postings but never overrides a hard rule or a clear fit judgement.
 */
import { companyTier } from "./company-size";
import { explainJobFit } from "./apply/job-fit";
import { dismissedJobs, listQueue } from "./apply/queue";
import { readRanked, readTracker } from "./connectors/jobs";

export const MAX_NUDGE = 10;
const MIN_SUPPORT = 3; // a feature seen on fewer weighted roles than this says nothing yet
const SMOOTHING = 4;
const MIN_EACH_SIDE = 5; // the nudge stays off until there are this many roles on each side

export type Signal = { company: string; title: string; weight: number; positive: boolean };
export type Preferences = { features: Map<string, { lift: number; support: number; positive: number; negative: number }>; positives: number; negatives: number; recentLiked: string[]; recentRemoved: string[] };

const STOP = new Set(("intern internship interns internships summer fall spring winter autumn year the and of for to in at a an with on by " +
  "us usa remote hybrid onsite on-site co op program programme student students undergraduate team new grad i ii iii part time full " +
  "based early career talent university campus opportunity opportunities job role position temporary seasonal paid level entry bs ms").split(" "));
/** Phrases kept whole because their words mean something different apart. */
const PHRASES: [string, RegExp][] = [
  ["forward deployed", /forward[- ]deployed/i], ["machine learning", /machine learning|\bml\b/i], ["data science", /data scien/i],
  ["product management", /product manag|\bapm\b/i], ["business intelligence", /business intelligence|\bbi\b/i],
  ["solutions engineering", /solutions? engineer/i], ["software engineering", /software (?:engineer|develop)/i],
  ["hardware", /hardware|firmware|electrical|embedded|asic|fpga|silicon/i],
];
/** Title words a phrase already stands for: counting them again would weigh one idea two or three times. */
const PHRASE_WORDS = new Set("forward deployed machine learning ml data science scientist product management manager apm business intelligence bi solutions solution engineering engineer software developer development hardware firmware electrical embedded asic fpga silicon".split(" "));

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The features one role is described by: title words and phrases, profile focus areas and company size. */
export function roleFeatures(role: { title: string; company: string }): string[] {
  const title = role.title.replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  const out = new Set<string>();
  const phrases = PHRASES.filter(([, re]) => re.test(title));
  for (const [name] of phrases) out.add(`phrase:${name}`);
  for (const word of title.toLowerCase().split(/[^a-z0-9+#]+/)) {
    if (word.length < 2 || STOP.has(word) || /^\d+$/.test(word) || (phrases.length && PHRASE_WORDS.has(word))) continue;
    out.add(`word:${word}`);
  }
  for (const focus of explainJobFit({ title: role.title, company: role.company, description: null, ai_engineering: false }, null).focus) out.add(`focus:${focus}`);
  const tier = companyTier(role.company);
  if (tier) out.add(`size:${tier}`);
  return [...out];
}

const APPLIED = new Set(["applied", "interview", "offer", "hired", "rejected", "ghosted"]);

/** What the user did with each role, strongest signal kept per company and title. */
export function learningSignals(): Signal[] {
  const byRole = new Map<string, Signal>();
  const add = (s: Signal) => {
    if (!s.company || !s.title) return;
    const key = `${norm(s.company)}|${norm(s.title)}`, prev = byRole.get(key);
    // An application outweighs an earlier removal of another copy of the same role, and the reverse.
    if (!prev || s.weight > prev.weight) byRole.set(key, s);
  };
  for (const app of readTracker().apps) {
    if (APPLIED.has(app.status)) add({ company: app.company, title: app.role, weight: 1, positive: true });
    else if (app.status === "drafted" || app.status === "held") add({ company: app.company, title: app.role, weight: 0.6, positive: true });
  }
  for (const item of listQueue()) {
    if (item.status === "skipped" || item.status === "draft_failed") continue; // the drafter's call, not the user's
    add({ company: item.company, title: item.title, weight: item.status === "submitted" ? 1 : 0.6, positive: true });
  }
  const dismissed = dismissedJobs();
  const postings = dismissed.some((d) => !d.title) ? new Map(readRanked().map((r) => [r.key, r])) : new Map();
  for (const d of dismissed) {
    const posting = postings.get(d.job_key);
    add({ company: d.company ?? posting?.company ?? "", title: d.title ?? posting?.title ?? "", weight: 0.9, positive: false });
  }
  return [...byRole.values()];
}

export function trainPreferences(signals: Signal[]): Preferences {
  let positives = 0, negatives = 0;
  const counts = new Map<string, { positive: number; negative: number }>();
  for (const s of signals) {
    if (s.positive) positives += s.weight; else negatives += s.weight;
    for (const f of roleFeatures(s)) {
      const c = counts.get(f) ?? { positive: 0, negative: 0 };
      if (s.positive) c.positive += s.weight; else c.negative += s.weight;
      counts.set(f, c);
    }
  }
  const prior = positives / Math.max(1e-9, positives + negatives);
  const logit = (p: number) => Math.log(p / (1 - p));
  const features = new Map<string, { lift: number; support: number; positive: number; negative: number }>();
  if (positives > 0 && negatives > 0) for (const [f, c] of counts) {
    const support = c.positive + c.negative;
    if (support < MIN_SUPPORT) continue;
    const rate = (c.positive + SMOOTHING * prior) / (support + SMOOTHING);
    features.set(f, { lift: logit(Math.min(0.99, Math.max(0.01, rate))) - logit(prior), support, positive: c.positive, negative: c.negative });
  }
  const label = (s: Signal) => `${s.title} at ${s.company}`;
  return { features, positives, negatives, recentLiked: signals.filter((s) => s.positive).slice(-15).map(label), recentRemoved: signals.filter((s) => !s.positive).slice(-15).map(label) };
}

const FOCUS_NAMES: Record<string, string> = { ai_engineering: "AI engineering", ai_solutions: "AI solutions", data: "data and analytics", sports: "sports", fintech: "fintech",
  product: "product", consulting: "consulting", vision: "computer vision", software: "software", co_op: "co-op" };
const featureLabel = (f: string) => {
  const [kind, value] = [f.slice(0, f.indexOf(":")), f.slice(f.indexOf(":") + 1)];
  if (kind === "focus") return `${FOCUS_NAMES[value] ?? value} roles`;
  if (kind === "size") return `${value} companies`;
  return `“${value}” in the title`;
};

/** Points to add to (or take from) a posting's score, with the features behind it. */
export function preferenceNudge(prefs: Preferences, role: { title: string; company: string }): { delta: number; reasons: string[] } {
  if (prefs.positives < MIN_EACH_SIDE || prefs.negatives < MIN_EACH_SIDE) return { delta: 0, reasons: [] };
  const hits = roleFeatures(role).flatMap((f) => { const v = prefs.features.get(f); return v ? [{ f, ...v }] : []; });
  if (!hits.length) return { delta: 0, reasons: [] };
  const total = hits.reduce((sum, h) => sum + h.lift * Math.min(1, h.support / 8), 0) / Math.sqrt(hits.length);
  const delta = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, Math.round(total * 5)));
  if (!delta) return { delta: 0, reasons: [] };
  const reasons = hits.filter((h) => Math.sign(h.lift) === Math.sign(delta)).sort((a, b) => Math.abs(b.lift) - Math.abs(a.lift)).slice(0, 2)
    .map((h) => `${featureLabel(h.f)}: applied to ${Math.round(h.positive)}, removed ${Math.round(h.negative)}`);
  return { delta, reasons };
}

/** Plain-language summary of what the user applies to and removes, for the AI ranker's prompt. */
export function preferenceSummary(prefs: Preferences): string {
  if (prefs.positives < MIN_EACH_SIDE || prefs.negatives < MIN_EACH_SIDE) return "";
  const ranked = [...prefs.features.entries()].sort((a, b) => b[1].lift - a[1].lift);
  const liked = ranked.filter(([, v]) => v.lift > 0.3).slice(0, 8).map(([f]) => featureLabel(f));
  const disliked = ranked.filter(([, v]) => v.lift < -0.3).slice(-8).reverse().map(([f]) => featureLabel(f));
  return [
    liked.length ? `Kinds of roles the candidate tends to apply to: ${liked.join(", ")}.` : "",
    disliked.length ? `Kinds of roles the candidate tends to remove from their feed: ${disliked.join(", ")}.` : "",
    prefs.recentLiked.length ? `Recent roles the candidate applied to or asked to prepare: ${prefs.recentLiked.slice(-10).join("; ")}.` : "",
    prefs.recentRemoved.length ? `Recent postings the candidate removed: ${prefs.recentRemoved.slice(-10).join("; ")}.` : "",
  ].filter(Boolean).join("\n");
}

let cache: { key: string; prefs: Preferences } | null = null;

/** Preferences from current data, rebuilt when the tracker, queue or removals change. */
export function currentPreferences(stamp: string): Preferences {
  if (cache?.key === stamp) return cache.prefs;
  const prefs = trainPreferences(learningSignals());
  cache = { key: stamp, prefs };
  return prefs;
}
