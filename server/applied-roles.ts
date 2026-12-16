import { postingIdentity } from "./apply/apply-url";
import { dismissedJobs, listQueue } from "./apply/queue";
import { readRanked, readTracker, type RankedJob } from "./connectors/jobs";
import type { RoleRef } from "./job-dedupe";

/**
 * Every role the user has applied to or is applying to: tracker rows (except ones they skipped) and everything in the apply queue.
 * Postings for these must not come back as new listings, whatever link or location they arrive under.
 */
export function appliedRoleRefs(): RoleRef[] {
  const tracked = readTracker().apps.filter((app) => app.status !== "skipped").map((app) => ({ url: app.source, company: app.company, title: app.role }));
  const queued = listQueue().map((item) => ({ url: item.url, company: item.company, title: item.title }));
  return [...tracked, ...queued].filter((ref) => ref.company && ref.title);
}

/**
 * Roles the user removed from the list. Postings for the same company and role in the same place stay out under any link or board.
 * Older removals did not store the role, so it is read from the posting they were removed from.
 */
export function dismissedRoleRefs(postings: RankedJob[] = readRanked()): RoleRef[] {
  const byKey = new Map(postings.map((posting) => [posting.key, posting]));
  const byLink = new Map(postings.flatMap((posting) => [posting.url, posting.postingUrl, posting.applyUrl]
    .filter((url): url is string => !!url).map((url) => [postingIdentity(url), posting] as const)));
  return dismissedJobs().flatMap((row) => {
    const posting = byKey.get(row.job_key) ?? byLink.get(postingIdentity(row.url));
    const company = row.company ?? posting?.company, title = row.title ?? posting?.title;
    if (!company || !title) return [];
    const location = row.location ?? posting?.location;
    return [{ url: row.url, company, title, places: location ? [location] : [] }];
  });
}
