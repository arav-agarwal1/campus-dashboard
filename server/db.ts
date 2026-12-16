import { Database } from "bun:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config";

mkdirSync(dirname(config.dbPath), { recursive: true, mode: 0o700 });
try { chmodSync(dirname(config.dbPath), 0o700); } catch {} // mkdir's mode only applies when it creates the folder
export const db = new Database(config.dbPath, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
// The -wal and -shm files hold recent writes, Google sign-in tokens included: owner-only like the database itself.
for (const file of [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`]) { try { chmodSync(file, 0o600); } catch {} }

db.exec(`
CREATE TABLE IF NOT EXISTS google_accounts (
  email TEXT PRIMARY KEY,
  refresh_token TEXT NOT NULL,
  access_token TEXT,
  expires_at INTEGER,
  scopes TEXT,
  added_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,           -- source:account:calendar:eventId
  source TEXT NOT NULL,          -- 'google' | 'canvas'
  account TEXT,
  calendar TEXT,
  title TEXT NOT NULL,
  start TEXT NOT NULL,           -- ISO
  end TEXT,
  all_day INTEGER DEFAULT 0,
  location TEXT,
  url TEXT,
  course TEXT,
  kind TEXT                      -- 'event' | 'assignment'
);
CREATE INDEX IF NOT EXISTS events_start ON events(start);
CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  thread_id TEXT,
  from_addr TEXT,
  to_addr TEXT,
  subject TEXT,
  snippet TEXT,
  date TEXT,
  unread INTEGER,
  important INTEGER,
  category TEXT,
  tag TEXT,
  url TEXT
);
CREATE INDEX IF NOT EXISTS emails_date ON emails(date);
-- Gmail messages the sync looked at and chose not to keep, so it doesn't download their details again.
CREATE TABLE IF NOT EXISTS gmail_skipped (id TEXT PRIMARY KEY, at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS drive_files (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  modified TEXT,
  url TEXT,
  course TEXT
);
CREATE TABLE IF NOT EXISTS bank_files (
  id TEXT PRIMARY KEY,
  course TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  url TEXT,
  folder TEXT,
  folder_url TEXT
);
CREATE TABLE IF NOT EXISTS sync_status (
  source TEXT PRIMARY KEY,
  last_ok TEXT,
  last_error TEXT,
  last_run TEXT,
  items INTEGER
);
CREATE TABLE IF NOT EXISTS done_items (
  id TEXT PRIMARY KEY,           -- event id marked done by the user
  done_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS oauth_state (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  task TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ai_usage_created ON ai_usage(created_at);
`);

export function recordSync(source: string, ok: boolean, items = 0, error?: string) {
  const now = new Date().toISOString();
  db.query(
    `INSERT INTO sync_status (source, last_ok, last_error, last_run, items)
     VALUES ($s, $ok, $err, $now, $items)
     ON CONFLICT(source) DO UPDATE SET
       last_ok = COALESCE($ok, last_ok), last_error = $err, last_run = $now,
       items = CASE WHEN $ok IS NOT NULL THEN $items ELSE items END`,
  ).run({ $s: source, $ok: ok ? now : null, $err: ok ? null : (error ?? "unknown error"), $now: now, $items: items });
}
