import { useEffect, useRef, useState } from "react";
import { useData } from "./api";
import { applicationLink } from "./links";

type QueueItem = { id: number; company: string; title: string; status: string; note: string | null; updated_at: string };
type Toast = { id: number; kind: "ok" | "warn" | "bad"; title: string; body: string; href: string };

const ACTIVE: Record<string, string> = { queued: "Waiting to draft", drafting: "Writing resume + cover letter", filling: "Filling application" };
const SEEN_KEY = "apply.seen";

const since = (sqlTime: string) => {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(sqlTime.replace(" ", "T") + "Z")) / 60_000));
  return mins < 1 ? "just now" : `${mins}m`;
};

/** What changed since the last poll, worded for a notification. */
function describe(item: QueueItem, before: string | undefined): Omit<Toast, "id" | "href"> | null {
  if (before === item.status) return null;
  const who = `${item.company} · ${item.title}`;
  if (item.status === "drafting") return { kind: "ok", title: "Drafting started", body: `${who}. This takes a few minutes; you'll get a notification when it's done.` };
  if (item.status === "ready" && before && ["queued", "drafting"].includes(before)) return { kind: "ok", title: "Resume and cover letter ready", body: `${who}. Open Applying to review them or fill the application.` };
  if (item.status === "skipped" && before && ["queued", "drafting"].includes(before)) return { kind: "warn", title: "Not drafted: job doesn't fit", body: `${item.company}: ${item.note ?? "the drafter decided to skip it."}` };
  if (item.status === "draft_failed") return { kind: "bad", title: "Draft failed", body: `${who}. ${item.note?.slice(0, 160) ?? ""} Retry from Applying.` };
  if (item.status === "needs_you" && before === "filling") return { kind: "warn", title: "Application needs you", body: `${who}. ${item.note ?? ""}` };
  if (item.status === "submitted" && before && before !== "submitted") return { kind: "ok", title: "Application submitted", body: who };
  return null;
}

function notifyDesktop(t: Omit<Toast, "id">) {
  if (typeof Notification === "undefined") return;
  const show = () => { const n = new Notification(t.title, { body: t.body, silent: false }); n.onclick = () => { window.focus(); location.hash = t.href; }; };
  if (Notification.permission === "granted") show();
  else if (Notification.permission === "default") Notification.requestPermission().then((p) => { if (p === "granted") show(); });
}

/** Sidebar status for drafting and filling, plus a toast and a system notification whenever one finishes. */
export function ApplyActivity() {
  const { data } = useData<{ items: QueueItem[] }>("/api/apply/queue", 0, 4000);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  useEffect(() => {
    if (!data) return;
    const seen: Record<string, string> = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null") ?? {};
    const first = !localStorage.getItem(SEEN_KEY);
    const fresh: Toast[] = [];
    for (const item of data.items) {
      const change = first ? null : describe(item, seen[item.id]);
      if (change) {
        const toast = { ...change, id: nextId.current++, href: applicationLink(item.id) };
        fresh.push(toast);
        notifyDesktop(toast);
      }
      seen[item.id] = item.status;
    }
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    if (fresh.length) setToasts((t) => [...t, ...fresh].slice(-4));
  }, [data]);

  useEffect(() => {
    if (!toasts.length) return;
    const timer = setTimeout(() => setToasts((t) => t.slice(1)), 15_000);
    return () => clearTimeout(timer);
  }, [toasts]);

  const active = (data?.items ?? []).filter((i) => ACTIVE[i.status]);
  return <>
    {active.length > 0 && <div className="activity" role="status" aria-live="polite">
      {active.slice(0, 3).map((i) => <a key={i.id} href={applicationLink(i.id)} className="activity-item">
        <span className="spinner" aria-hidden />
        <span><b>{i.company}</b><small>{ACTIVE[i.status]} · {since(i.updated_at)}</small></span>
      </a>)}
      {active.length > 3 && <a href="#/jobs?view=applying" className="meta">+{active.length - 3} more</a>}
    </div>}
    <div className="toasts" aria-live="assertive">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>
        <a href={t.href} onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}><b>{t.title}</b><span>{t.body}</span></a>
        <button className="small icon" aria-label="Dismiss" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>✕</button>
      </div>)}
    </div>
  </>;
}

/** Ask for notification permission at a moment the user expects it (right after starting a draft). */
export function askToNotify() {
  if (typeof Notification !== "undefined" && Notification.permission === "default") Notification.requestPermission();
}
