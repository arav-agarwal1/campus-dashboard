import { readPublicPosting, type PublicPosting } from "./apply/public-posting";
import { loadApplicant } from "./apply/profile";
import { readRanked, type RankedJob } from "./connectors/jobs";
import { rankPosting } from "./job-ranking";
import { saveJobSource } from "./job-source-store";

export function sourceUrl(value: unknown) {
  const url = typeof value === "string" && value.length <= 4096 ? URL.parse(value.trim()) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) || !/[a-z]/i.test(url.hostname.split(".").at(-1) ?? "")) {
    throw new Error("Enter a public HTTPS posting link.");
  }
  return url.toString();
}

export async function editJobSource(key: string, value: unknown, lookup = readPublicPosting) {
  const url = sourceUrl(value);
  const job = readRanked().find((row) => row.key === key);
  if (!job || job.status === "applied") throw new Error("This posting is unavailable for editing.");
  const posting = await lookup(url, job.title, new AbortController().signal);
  const latest = readRanked().find((row) => row.key === key);
  if (!latest || latest.status === "applied" || latest.sourceEditedAt !== job.sourceEditedAt) {
    throw new Error("The source changed while fetching. Reopen Details and try again.");
  }
  if (!posting && latest.sourceEditedAt && latest.url === url && latest.description) {
    return { key, status: "unavailable", score: latest.rank_score,
      message: "The source could not be refreshed. The last saved description and fit are still available." };
  }
  return saveSourceResult(latest, url, posting);
}

export function saveSourceResult(job: RankedJob, url: string, posting: PublicPosting | null) {
  const now = new Date().toISOString();
  const open = posting?.status === "open" ? posting : null;
  const day = (value?: string) => value?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
  const deadline = day(open?.deadline);
  const expired = posting?.status === "closed" || (!!deadline && deadline < now.slice(0, 10));
  const rankJob = { ...job, title: open?.title ?? job.title, posted: day(open?.posted) ?? undefined };
  const profile = open ? loadApplicant() : null;
  const rank = open ? rankPosting(rankJob, open.description, profile?.isExample ? null : profile?.applicant ?? null, now.slice(0, 10)) : null;
  const status = expired ? "expired" : rank ? "ranked" : "needs_review";
  const reason = expired ? "The employer posting is closed or past its deadline." :
    rank ? `Description refreshed and fit reranked to ${rank.rank_score}/100.` :
    "Link saved. The source did not expose a matching job description, so fit is awaiting review.";
  saveJobSource(job.key, {
    ...rank, status, url, posting_url: url, apply_url: url, source_edited_at: now,
    source_status: expired ? "closed" : open ? "verified" : "unverified",
    title: rankJob.title, full_description: open?.description ?? null, description: null, descriptionSource: null,
    description_source: open?.url ?? null, posted: day(open?.posted), deadline,
    location: open?.location ?? null, locations: open?.location ? [open.location] : [], workplace: open?.workplace ?? null,
    workplace_type: null, remote_region: null, remoteRegion: null, pay: open?.pay ?? null, pay_details: null, payDetails: null,
    easy_apply: false, easyApply: false, application_type: null, veto_override: false,
    rank_score: rank?.rank_score ?? null, rank_method: rank?.rank_method ?? null, rank_date: rank?.rank_date ?? null,
    rank_verdict: rank?.rank_verdict ?? null, rank_veto: rank?.rank_veto ?? null, rank_note: rank?.rank_note ?? null,
    rank_focus: rank?.rank_focus ?? null, rank_location: rank?.rank_location ?? null, rank_eligibility: rank?.rank_eligibility ?? null,
    coding_screen: rank?.coding_screen ?? false, rank_coding_screen: false, triage_note: null,
    verified_live_at: open && !expired ? now.slice(0, 10) : null, skip_reason: expired ? reason : null,
  });
  return { key: job.key, status, score: rank?.rank_score ?? null, message: reason };
}
