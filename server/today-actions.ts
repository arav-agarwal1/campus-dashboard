import type { Application } from "./connectors/jobs";
import type { QueueItem } from "./apply/types";

type JobActionKind = "resume" | "retry" | "review_draft" | "interview" | "offer" | "follow_up" | "no_reply";

/** Applied this many days ago with no reply: suggest closing it out instead of following up. */
export const NO_REPLY_DAYS = 35;
export type JobAction = {
  /** Stable id for dismissing this action (kind + application identity). */
  key: string;
  kind: JobActionKind;
  company: string;
  role: string;
  date: string;
  source: string;
  applicationId?: number;
  tracker?: { company: string; role: string; date: string; source: string };
};

export function todayJobActions(queue: QueueItem[], tracker: Application[], today: Date): JobAction[] {
  const actions: JobAction[] = [];
  const inProgress = new Set<string>();
  for (const item of queue) {
    const retry = item.status === "draft_failed" || item.status === "failed";
    if (!retry && !["opened", "queued", "drafting", "ready", "filling", "needs_you"].includes(item.status)) continue;
    inProgress.add(item.url);
    actions.push({
      key: `${retry ? "retry" : "resume"}|queue|${item.id}`,
      kind: retry ? "retry" : "resume", company: item.company, role: item.title, date: item.updated_at, source: item.url,
      applicationId: item.id,
    });
  }
  for (const row of tracker) {
    let kind: JobActionKind;
    if (row.status === "interview") kind = "interview";
    else if (row.status === "offer") kind = "offer";
    else if (["drafted", "held"].includes(row.status) && !inProgress.has(row.source)) kind = "review_draft";
    else if (row.status === "applied" && !/\bfollow[- ]up sent\b/i.test(row.notes)) {
      const updated = new Date(row.last_update + "T00:00:00");
      if (!Number.isFinite(+updated) || updated > new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7)) continue;
      kind = updated <= new Date(today.getFullYear(), today.getMonth(), today.getDate() - NO_REPLY_DAYS) ? "no_reply" : "follow_up";
    } else continue;
    actions.push({
      key: `${kind}|${row.company}|${row.role}|${row.source}`,
      kind, company: row.company, role: row.role, date: row.last_update, source: row.source,
      tracker: { company: row.company, role: row.role, date: row.date, source: row.source },
    });
  }
  const priority: Record<JobActionKind, number> = { offer: 0, interview: 1, resume: 2, retry: 3, review_draft: 4, follow_up: 5, no_reply: 6 };
  return actions.sort((a, b) => priority[a.kind] - priority[b.kind] || b.date.localeCompare(a.date));
}
