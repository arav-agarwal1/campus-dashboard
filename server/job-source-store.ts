import { db } from "./db";

db.exec(`CREATE TABLE IF NOT EXISTS job_source_edits (
  job_key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
)`);

export function jobSourceEdits() {
  const rows = db.query("SELECT job_key, value FROM job_source_edits").all() as { job_key: string; value: string }[];
  return new Map(rows.map(({ job_key, value }) => [job_key, JSON.parse(value)]));
}

export function jobSourceRevision() {
  return db.query("SELECT COALESCE(SUM(revision), 0) AS revision FROM job_source_edits").get() as { revision: number };
}

export function saveJobSource(key: string, edit: Record<string, unknown>) {
  db.query(`INSERT INTO job_source_edits (job_key, value) VALUES (?, ?)
    ON CONFLICT(job_key) DO UPDATE SET value = excluded.value, revision = job_source_edits.revision + 1`).run(key, JSON.stringify(edit));
}
