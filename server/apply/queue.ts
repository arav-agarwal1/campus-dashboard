import { db } from "../db";
import { detectAts, type QueueItem, type QueueStatus } from "./types";

db.exec(`
CREATE TABLE IF NOT EXISTS dismissed_jobs (job_key TEXT PRIMARY KEY, url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS apply_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_key TEXT UNIQUE,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  portal TEXT,
  ats TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  fit_score INTEGER,
  verdict TEXT,
  cv_pdf TEXT,
  cl_pdf TEXT,
  cl_txt TEXT,
  note TEXT,
  log TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Per-application graduation date (one of GRADUATION_ALTERNATIVES), chosen by the user when a posting's window excludes their default graduation date.
if (!(db.query("PRAGMA table_info(apply_queue)").all() as { name: string }[]).some((c) => c.name === "grad_override")) {
  db.exec("ALTER TABLE apply_queue ADD COLUMN grad_override TEXT");
}

export function setGradOverride(id: number, value: string | null) {
  db.query("UPDATE apply_queue SET grad_override = ?, updated_at = datetime('now') WHERE id = ?").run(value, id);
}

export function listQueue(): QueueItem[] {
  return db.query("SELECT * FROM apply_queue ORDER BY CASE status WHEN 'needs_you' THEN 0 WHEN 'ready' THEN 1 WHEN 'filling' THEN 2 WHEN 'drafting' THEN 3 WHEN 'queued' THEN 4 ELSE 5 END, updated_at DESC").all() as QueueItem[];
}

export function getItem(id: number): (QueueItem & { portal: string | null }) | null {
  return (db.query("SELECT * FROM apply_queue WHERE id = ?").get(id) as any) ?? null;
}

export function addItem(job: { job_key?: string | null; company: string; title: string; url: string; portal?: string | null }, status: "opened" | "queued" = "queued"): QueueItem {
  const existing = job.job_key ? (db.query("SELECT * FROM apply_queue WHERE job_key = ?").get(job.job_key) as QueueItem | null) : null;
  if (existing) return existing;
  const row = db.query(
    `INSERT INTO apply_queue (job_key, company, title, url, portal, ats, status) VALUES ($key, $company, $title, $url, $portal, $ats, $status) RETURNING *`,
  ).get({ $key: job.job_key ?? null, $company: job.company, $title: job.title, $url: job.url, $portal: job.portal ?? null, $ats: detectAts(job.url), $status: status });
  return row as QueueItem;
}

export function update(id: number, patch: Partial<Omit<QueueItem, "id" | "log">> & { status?: QueueStatus }, logLine?: string) {
  const cols = Object.keys(patch);
  const sets = cols.map((c) => `${c} = $${c}`);
  if (logLine) sets.push(`log = log || $log`);
  sets.push("updated_at = datetime('now')");
  const params: Record<string, any> = { $id: id };
  for (const c of cols) params[`$${c}`] = (patch as any)[c] ?? null;
  if (logLine) params.$log = `${new Date().toISOString().slice(0, 16).replace("T", " ")}  ${logLine}\n`;
  db.query(`UPDATE apply_queue SET ${sets.join(", ")} WHERE id = $id`).run(params);
}

// A removed posting keeps its company, role and place, so the same role from another board or link is recognised later.
for (const column of ["company", "title", "location"]) {
  if (!(db.query("PRAGMA table_info(dismissed_jobs)").all() as { name: string }[]).some((info) => info.name === column)) db.exec(`ALTER TABLE dismissed_jobs ADD COLUMN ${column} TEXT`);
}

export type DismissedJob = { job_key: string; url: string; company: string | null; title: string | null; location: string | null };

export function dismissedJobs() {
  return db.query("SELECT job_key, url, company, title, location FROM dismissed_jobs").all() as DismissedJob[];
}

export function dismissJob(key: string, url: string, role: { company?: string | null; title?: string | null; location?: string | null } = {}) {
  db.query("INSERT OR REPLACE INTO dismissed_jobs (job_key, url, company, title, location) VALUES (?, ?, ?, ?, ?)")
    .run(key, url, role.company ?? null, role.title ?? null, role.location ?? null);
}

export function removeItem(id: number) {
  db.query("DELETE FROM apply_queue WHERE id = ?").run(id);
}

/** Items left mid-flight by a restart go back to a resumable state. */
export function recoverInterrupted() {
  db.query("UPDATE apply_queue SET status = 'queued', log = log || 'restart: drafting interrupted, re-queued\n' WHERE status = 'drafting'").run();
  db.query("UPDATE apply_queue SET status = 'ready' WHERE status = 'filling'").run();
}
