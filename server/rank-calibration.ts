/**
 * Keeps AI feed scores on the drafter's scale. Each time a draft returns a fit score for a posting the AI ranker had scored,
 * the pair is stored; AI scores are then shifted by the (shrunk) average gap, so "85 in the feed" means "about 85 when drafted".
 */
import { db } from "./db";

db.exec(`CREATE TABLE IF NOT EXISTS rank_calibration (
  key TEXT PRIMARY KEY, ai_score REAL NOT NULL, draft_score REAL NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')))`);

const WINDOW = 40; // most recent pairs
const MIN_PAIRS = 5;
const MAX_SHIFT = 15;

export function recordCalibration(key: string, aiScore: number, draftScore: number) {
  if (![aiScore, draftScore].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) return;
  db.query("INSERT OR REPLACE INTO rank_calibration (key, ai_score, draft_score, at) VALUES (?, ?, ?, datetime('now'))").run(key, aiScore, draftScore);
  cached = null;
}

let cached: { at: number; offset: number; pairs: number } | null = null;

/** Points to add to an AI score. Shrinks toward zero while there are few pairs; zero below MIN_PAIRS. */
export function calibrationOffset(): { offset: number; pairs: number } {
  if (cached && Date.now() - cached.at < 60_000) return cached;
  const rows = db.query("SELECT ai_score, draft_score FROM rank_calibration ORDER BY at DESC LIMIT ?").all(WINDOW) as { ai_score: number; draft_score: number }[];
  let offset = 0;
  if (rows.length >= MIN_PAIRS) {
    const mean = rows.reduce((sum, r) => sum + (r.draft_score - r.ai_score), 0) / rows.length;
    offset = Math.round(Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, mean * rows.length / (rows.length + MIN_PAIRS))));
  }
  cached = { at: Date.now(), offset, pairs: rows.length };
  return cached;
}
