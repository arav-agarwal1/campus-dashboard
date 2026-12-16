import { useCallback, useEffect, useRef, useState } from "react";

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(path, { signal });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

export async function post<T>(path: string, method = "POST"): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-dashboard": "1" } });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

/** Fetch on mount, refetch every `everyMs` and whenever `refresh` is bumped. */
export function useData<T>(path: string, refresh: number, everyMs = 60_000) {
  const [result, setResult] = useState<{ path: string; data: T | null; error: string | null } | null>(null);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    get<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ path, data, error: null });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult((previous) => ({
        path, data: previous?.path === path ? previous.data : null, error: String(error.message ?? error),
      }));
    });
  }, [path]);
  useEffect(() => {
    load();
    const timer = setInterval(load, everyMs);
    return () => { clearInterval(timer); pending.current?.abort(); };
  }, [load, refresh, everyMs]);
  const current = result?.path === path ? result : null;
  return { data: current?.data ?? null, error: current?.error ?? null, reload: load };
}

export type Ev = {
  id: string; source: "google" | "canvas" | "apple"; account: string | null; calendar: string; title: string;
  start: string; end: string | null; all_day: boolean; location: string | null; url: string | null;
  course: string | null; kind: "event" | "assignment"; done: boolean;
};

export type Email = {
  id: string; account: string; from_addr: string; subject: string; snippet: string; date: string;
  unread: number; important: number; tag: string; url: string;
};

// ---------- date helpers ----------
const isDateOnly = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
export const toDate = (s: string) => (isDateOnly(s) ? new Date(`${s}T00:00:00`) : new Date(s));
/** Date-only assignments stay due through the end of their displayed local day. */
export function dueTime(event: Pick<Ev, "start" | "all_day">) {
  const date = toDate(event.start);
  if (event.all_day || isDateOnly(event.start)) date.setHours(23, 59, 59, 999);
  return date.getTime();
}
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function fmtTime(e: { start: string; all_day: boolean }) {
  if (e.all_day) return "All day";
  return toDate(e.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function relDay(s: string) {
  const d = toDate(s);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((that.getTime() - today.getTime()) / 86400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff < 0) return `${-diff} days ago`;
  if (diff < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function fmtDue(e: { start: string; all_day: boolean }) {
  const d = toDate(e.start);
  const time = e.all_day ? "" : ` · ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return `${relDay(e.start)}${time}`;
}

export function ago(iso: string | null) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const senderName = (from: string) => from.replace(/<.*>/, "").replace(/"/g, "").trim() || from;

export type AccountInfo = { email: string; connectedAt: string; expires: string | null; needsReconnect: boolean };
export const reconnectUrl = (email: string) => `/api/google/connect?hint=${encodeURIComponent(email)}`;
/** Hours until a Testing-mode Google sign-in expires (null when the app is published). */
export const hoursLeft = (a: AccountInfo) => (a.expires ? (new Date(a.expires).getTime() - Date.now()) / 3600_000 : null);
