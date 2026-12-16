import { isJobBoard, postingIdentity } from "./apply/apply-url";

/**
 * One listing per real posting.
 *
 * - Two rows with the same application link are the same posting, so they become one listing whose locations are the union.
 *   (Different links stay separate even when company and title match: they can be different requisitions with different pay.)
 * - A job-board copy (LinkedIn, Jobright...) is not a distinguishing link: boards post one copy per location, and their links say
 *   nothing about the employer's requisition. Board copies of the same company and role merge with each other, and fold into the
 *   employer's own listing when a location is shared. Two employer links merge only when the role is the same in exactly the same places; per-location requisitions stay separate.
 */

const AGGREGATOR_HOSTS = /(^|\.)jobright\.ai$/i;

export function isAggregatorUrl(url?: string | null) {
  try { return !!url && AGGREGATOR_HOSTS.test(new URL(url).hostname); } catch { return false; }
}

const LEGAL_SUFFIX = /\b(?:inc|llc|ltd|corp|corporation|co|company|plc|gmbh|the)\b/g;
/** Subsidiaries that post the same requisitions under the parent's name (Kensho is S&P Global's AI unit). */
const COMPANY_ALIASES: Array<[RegExp, string]> = [[/^kensho(?: |$)/, "s and p global"]];
export function companyKey(name: string) {
  const key = name.toLowerCase().replace(/&/g, " and ").replace(LEGAL_SUFFIX, " ").replace(/[^a-z0-9]+/g, " ").trim();
  return COMPANY_ALIASES.find(([pattern]) => pattern.test(key))?.[1] ?? key;
}

/** "Shield" and "Shield AI" name the same employer; "Meta" and "Metabase" do not (whole words only). */
export function companiesMatch(a: string, b: string) {
  const x = companyKey(a), y = companyKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && long.startsWith(`${short} `);
}

/** The role without its season, year or trailing location, so "Software Engineer Intern (2027) - Austin, TX" matches "Software Engineer Intern". */
const TITLE_STOPWORDS = new Set(["intern", "program", "the", "a", "an", "and", "of", "for", "in", "to", "with", "hiring", "now", "paid", "unpaid"]);
/** One word per concept, so "Engineering", "Engineer" and "Engineers" read alike. */
const TITLE_SYNONYMS: Record<string, string> = { engineering: "engineer", engineers: "engineer", developers: "developer", analytics: "analyst", analysis: "analyst", analysts: "analyst", scientists: "scientist" };
/**
 * The role reduced to its meaning: no season, year, location, "intern" or punctuation, one spelling per concept, and words in a fixed order.
 * "Intern - Data Science - SMAI" and "Data Science Intern, SMAI" read alike, "Summer 2027 Internship - Software Engineer" matches
 * "Software Engineering Intern", and "Data Engineer" still differs from "Data Scientist".
 */
export function titleKey(title: string) {
  const text = title.toLowerCase()
    .replace(/&/g, " and ")
    .replace(/artificial intelligence/g, "ai")
    .replace(/\bco-?ops?\b/g, "coop")
    // Posting numbers say nothing about the role: "- JobID-0364", "(Req R-102881)", "#4411", "Intern-41029".
    .replace(/\b(?:job\s?id|req(?:uisition)?|job\s?(?:no|number)|ref(?:erence)?)\s*[-:#.]?\s*[a-z]{0,4}-?\d[a-z0-9-]*/g, " ")
    .replace(/\b[a-z]{1,3}-?\d{4,}\b|#\s*\d+/g, " ")
    .replace(/\s*[-–—]\s*\d{3,}\s*$/, "")
    .replace(/\s*[-–—,]\s*[a-z .'’]+,\s*[a-z]{2}\s*$/i, "")
    .replace(/\(\s*[a-z .'’]+,\s*[a-z]{2}\s*\)/gi, " ")
    .replace(/\b(?:summer|fall|spring|winter)\b/g, " ")
    .replace(/\b(?:of\s+)?20\d{2}\b|\bfy\s?\d{2}\b/g, " ")
    .replace(/\b(?:bs|ba|ms|bsc|msc|phd|mba)(?:\s*\/\s*(?:bs|ba|ms|bsc|msc|phd))*\b/g, " ")
    .replace(/\binternships?\b/g, "intern")
    .replace(/\(\s*(?:remote|hybrid|on-?site|paid|unpaid|us|usa|u\.s\.)\s*\)/g, " ");
  const words = [...new Set(text.split(/[^a-z0-9]+/).filter(Boolean).map((word) => TITLE_SYNONYMS[word] ?? word).filter((word) => !TITLE_STOPWORDS.has(word) && !/^\d{4,}$/.test(word)))].sort();
  return words.length ? words.join(" ") : "intern";
}

const STATES: Record<string, string> = Object.fromEntries(Object.entries({
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH",
  "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
}));
const COUNTRY = /^(?:united states(?: of america)?|usa|us|u\.s\.a?\.?|canada)$/i;

/** "Seattle, WA", "Seattle, Washington, United States" and "Seattle, WA +1" are one place; so are "Saint Louis" and "St. Louis". */
function parsePlace(raw: string) {
  const text = raw.replace(/\s*\+\d+\s*$/, "").replace(/\s+(?:USA|US)$/i, "").trim();
  const parts = text.split(",").map((part) => part.trim()).filter(Boolean).filter((part) => !COUNTRY.test(part));
  const city = (parts[0] ?? "").toLowerCase().replace(/\bsaint\b/g, "st").replace(/^mount\b/, "mt").replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();
  const region = parts.slice(1).map((part) => STATES[part.toLowerCase()] ?? (/^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : "")).find(Boolean) ?? "";
  return { text, city, region };
}
const samePlace = (a: ReturnType<typeof parsePlace>, b: ReturnType<typeof parsePlace>) =>
  (!!a.city && a.city === b.city && (!a.region || !b.region || a.region === b.region))
  // A bare country ("United States") names no city but two identical ones are the same place.
  || (!a.city && !b.city && !!a.text && a.text.toLowerCase() === b.text.toLowerCase());

/** Union of places in order, one entry per real place. Strings holding several places ("A, TX; B, VT") are split. */
export function mergeLocations(...lists: Array<ReadonlyArray<string | null | undefined> | string | null | undefined>): string[] {
  const out: Array<ReturnType<typeof parsePlace>> = [];
  for (const list of lists) {
    for (const raw of Array.isArray(list) ? list : [list]) {
      for (const part of String(raw ?? "").replace(/\s*\(\s*also\s+([^)]*)\)/gi, "; $1").split(/\s·\s|;/)) {
        const place = parsePlace(part);
        if (place.text && !out.some((known) => samePlace(known, place))) out.push(place);
      }
    }
  }
  return out.map((place) => place.text);
}

/** Both lists must name a place, and they must share one. Unknown locations cannot confirm a match. */
export function locationsOverlap(a: string[], b: string[]) {
  const first = mergeLocations(a).map(parsePlace), second = mergeLocations(b).map(parsePlace);
  return first.some((x) => second.some((y) => samePlace(x, y)));
}

type Shape = {
  url: string; postingUrl?: string | null; applyUrl?: string | null;
  company: string; title: string; location?: string | null; locations?: string[]; sourceEditedAt?: string | null;
};
const placesOf = (job: Shape) => mergeLocations(job.locations, job.location);
export const listingIdentity = (job: Shape) => postingIdentity(job.applyUrl ?? job.postingUrl ?? job.url);

/** Same employer, same role, shared location. */
export function sameRole(a: { company: string; title: string; locations: string[] }, b: { company: string; title: string; locations: string[] }) {
  return companiesMatch(a.company, b.company) && titleKey(a.title) === titleKey(b.title) && locationsOverlap(a.locations, b.locations);
}

/** The employer's requisition number when its link carries one (iCIMS /jobs/28097, Greenhouse ?gh_jid=...), scoped to the company. */
function requisitionKey(job: Shape) {
  for (const url of [job.applyUrl, job.postingUrl, job.url]) {
    const id = url?.match(/[?&](?:gh_jid|jid|job_?id|req_?id)=(\d{4,})/i)?.[1] ?? url?.match(/\/jobs\/(\d{4,})(?:[/?#]|$)/i)?.[1];
    if (id) return `${companyKey(job.company)}|${id}`;
  }
  return "";
}

const linkOf = (job: Shape) => job.applyUrl ?? job.postingUrl ?? job.url;
const onBoard = (job: Shape) => isJobBoard(linkOf(job)) || isAggregatorUrl(linkOf(job));

const pick = (source: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));

function absorb<T extends Shape>(base: T, other: T): T {
  // Keep the listing that carries the employer's own link, with its places first.
  const edited = (base.sourceEditedAt ?? "") !== (other.sourceEditedAt ?? "");
  const preferOther = edited ? (other.sourceEditedAt ?? "") > (base.sourceEditedAt ?? "") : onBoard(base) && !onBoard(other);
  const [winner, rest] = preferOther ? [other, base] : [base, other];
  if (winner.sourceEditedAt) return winner;
  const locations = mergeLocations(placesOf(winner), placesOf(rest));
  // The merged listing keeps the best assessment either copy earned, not the lower one that happens to carry the employer's link.
  const score = (job: Shape) => (job as { rank_score?: number | null }).rank_score ?? -1;
  const rated = score(rest) > score(winner) ? pick(rest as Record<string, unknown>, ["rank_score", "rank_verdict", "rank_note", "rank_method", "rank_date"]) : {};
  return { ...winner, ...rated, locations, location: locations.join(" · ") || null };
}

export function dedupeListings<T extends Shape>(jobs: T[]): T[] {
  // 1. The same application link, whichever source or location listed it.
  let merged: T[] = [];
  const byLink = new Map<string, number>();
  const byRequisition = new Map<string, number>();
  for (const job of jobs) {
    const id = listingIdentity(job), requisition = requisitionKey(job);
    const at = (id ? byLink.get(id) : undefined) ?? (requisition ? byRequisition.get(requisition) : undefined);
    if (at === undefined) {
      if (id) byLink.set(id, merged.length);
      if (requisition) byRequisition.set(requisition, merged.length);
      merged.push(job);
    } else {
      merged[at] = absorb(merged[at]!, job);
      if (id) byLink.set(id, at);
      if (requisition) byRequisition.set(requisition, at);
    }
  }
  const role = (job: T) => ({ company: job.company, title: job.title, locations: placesOf(job) });
  const fold = (pick: (job: T, other: T) => boolean) => {
    const kept: T[] = [];
    const byTitle = new Map<string, number[]>();
    for (const job of merged) {
      const title = titleKey(job.title);
      const bucket = title ? byTitle.get(title) ?? [] : [];
      const at = bucket.find((index) => companiesMatch(kept[index]!.company, job.company) && pick(kept[index]!, job));
      if (at !== undefined) { kept[at] = absorb(kept[at]!, job); continue; }
      if (title) byTitle.set(title, [...bucket, kept.length]);
      kept.push(job);
    }
    merged = kept;
  };
  // 2. Board copies of one role (one per location) are one listing.
  fold((a, b) => onBoard(a) && onBoard(b));
  // 2b. Employer links that differ only by requisition number, for the same role in exactly the same places, are reposts of one job.
  fold((a, b) => !onBoard(a) && !onBoard(b) && sameRole(role(a), role(b)) && placesOf(a).length === placesOf(b).length
    && locationsOverlap(placesOf(a), placesOf(b)) && placesOf(a).every((place) => locationsOverlap([place], placesOf(b))));
  // 3. A board copy folds into the employer's own listing when they share a location.
  fold((a, b) => onBoard(a) !== onBoard(b) && sameRole(role(a), role(b)));
  // One entry per real place, however the sources spelled it ("Palo Alto, California" and "Palo Alto, CA").
  return merged.map((job) => {
    const locations = mergeLocations(placesOf(job));
    return { ...job, locations, location: locations.join(" · ") || null };
  });
}

/** `places`, when given, limits a match to postings in one of those places (a role removed in one city is not removed everywhere). */
export type RoleRef = { url?: string | null; company: string; title: string; places?: string[] };

/** Roles the user has already applied to (or is applying to): the same link, or the same company and role on any link or location. */
export function roleMatcher(refs: RoleRef[]) {
  const ids = new Set(refs.map((ref) => (ref.url ? postingIdentity(ref.url) : "")).filter(Boolean));
  const roles = new Map<string, Array<{ company: string; places: string[] }>>();
  for (const ref of refs) {
    const title = titleKey(ref.title);
    if (title) roles.set(title, [...(roles.get(title) ?? []), { company: ref.company, places: mergeLocations(ref.places ?? []) }]);
  }
  return (job: Pick<Shape, "company" | "title" | "url" | "postingUrl" | "applyUrl"> & { location?: string | null; locations?: string[] }) => {
    if ([job.url, job.postingUrl, job.applyUrl].some((url) => !!url && ids.has(postingIdentity(url)))) return true;
    const places = mergeLocations(job.locations, job.location);
    return (roles.get(titleKey(job.title)) ?? []).some((ref) => companiesMatch(ref.company, job.company)
      && (!ref.places.length || !places.length || locationsOverlap(ref.places, places)));
  };
}
