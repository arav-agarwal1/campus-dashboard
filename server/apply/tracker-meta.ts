/** Location and pay for tracked applications: manual values first, then what the notes and role title say. */
import { db } from "../db";

db.exec("CREATE TABLE IF NOT EXISTS tracker_meta (key TEXT PRIMARY KEY, location TEXT, pay TEXT, at TEXT DEFAULT (datetime('now')))");

type Identity = { company: string; role: string; source: string; date: string };
export const metaKey = (a: Identity) => JSON.stringify([a.company, a.role, a.source, a.date]);

const STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY";
const CITY_STATE = new RegExp(`\\b([A-Z][a-zA-Z.]+(?: [A-Z][a-zA-Z.]+){0,2}), (${STATES})\\b`, "g");
const KNOWN_CITY = /\b(Atlanta|New York|NYC|Chicago|Dallas|Denver|Austin|Seattle|San Francisco|Boston|New Orleans|Charlotte|Columbus|Louisville|Salt Lake City|Spring House|Houston|Los Angeles|Washington, D\.?C\.?)\b/;
const MODE = /\b(remote|hybrid|on-?site)\b/i;
const PAY = /\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k\b)?(?:\s*(?:-|–|to)\s*\$?\s?\d[\d,]*(?:\.\d+)?\s*(?:k\b)?)?\s*(?:\/\s*|per\s+|an?\s+)(?:hr|hour|yr|year|week|wk|month)\b/i;

export function guessLocation(role: string, notes: string): string | null {
  const paren = role.match(/\(([^)]*)\)/g)?.map((p) => p.slice(1, -1)).join(", ") ?? "";
  for (const text of [paren, notes]) {
    const cities = [...new Set([...text.matchAll(CITY_STATE)].map((m) => `${m[1]}, ${m[2]}`))].filter((c) => !/^(Summer|Fall|Spring|Winter|Intern)/.test(c));
    const city = cities[0] ?? text.match(KNOWN_CITY)?.[0];
    const mode = text.match(MODE)?.[1];
    if (city || (mode && text === paren)) return [city, mode && mode[0].toUpperCase() + mode.slice(1).toLowerCase()].filter(Boolean).join(" · ");
  }
  const mode = notes.match(MODE)?.[1];
  return mode ? mode[0].toUpperCase() + mode.slice(1).toLowerCase() : null;
}

export function guessPay(notes: string): string | null {
  return notes.match(PAY)?.[0].replace(/\s+/g, " ").trim() ?? null;
}

export function readMeta(): Map<string, { location: string | null; pay: string | null }> {
  const rows = db.query("SELECT key, location, pay FROM tracker_meta").all() as { key: string; location: string | null; pay: string | null }[];
  return new Map(rows.map((r) => [r.key, { location: r.location, pay: r.pay }]));
}

export function saveMeta(a: Identity, patch: { location?: string; pay?: string }) {
  const cur = readMeta().get(metaKey(a)) ?? { location: null, pay: null };
  const clean = (v: string | undefined, old: string | null) => (v === undefined ? old : v.trim().slice(0, 120) || null);
  db.query("INSERT OR REPLACE INTO tracker_meta (key, location, pay) VALUES (?, ?, ?)")
    .run(metaKey(a), clean(patch.location, cur.location), clean(patch.pay, cur.pay));
}
