import { config } from "../config";
import { db, recordSync } from "../db";

export type IcsEvent = {
  uid: string;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  url?: string;
  location?: string;
  course?: string;
  kind: "assignment" | "event";
};

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function unescape(v: string) {
  return v.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

/** Parse an ICS date value. Returns ISO string and whether it is a date-only value. */
export function parseIcsDate(value: string, params: string): { iso: string; allDay: boolean } {
  const v = value.trim();
  if (/VALUE=DATE(?!-)/.test(params) || /^\d{8}$/.test(v)) {
    const y = v.slice(0, 4), m = v.slice(4, 6), d = v.slice(6, 8);
    return { iso: `${y}-${m}-${d}`, allDay: true };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return { iso: v, allDay: false };
  const [, y, mo, d, h, mi, s, z] = m;
  if (z) return { iso: `${y}-${mo}-${d}T${h}:${mi}:${s}Z`, allDay: false };
  // Floating or TZID time: Canvas uses the account zone (America/New_York), same as this Mac.
  return { iso: new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`).toISOString(), allDay: false };
}

/** "[CS-1332-A]" → "CS 1332"; cross-listed "[CS/ME/MGT-3743-TM]" → the listing you're enrolled in (CURRENT_COURSES), else the first. */
export function courseFromTitle(title: string): string | undefined {
  const m = title.match(/\[((?:[A-Z]{2,4}\/)*[A-Z]{2,4})[- ]?(\d{4})[^\]]*\]\s*$/);
  if (!m) return undefined;
  const options = m[1].split("/").map((s) => `${s} ${m[2]}`);
  const mine = config.currentCourses.map((c) => c.toUpperCase().replace(/[\s\-_]+/, " "));
  return options.find((o) => mine.includes(o)) ?? options[0];
}

export function parseIcs(text: string): IcsEvent[] {
  const out: IcsEvent[] = [];
  let cur: Record<string, { value: string; params: string }> | null = null;
  for (const line of unfold(text)) {
    if (line === "BEGIN:VEVENT") { cur = {}; continue; }
    if (line === "END:VEVENT") {
      if (cur?.DTSTART && cur.SUMMARY) {
        const start = parseIcsDate(cur.DTSTART.value, cur.DTSTART.params);
        const end = cur.DTEND ? parseIcsDate(cur.DTEND.value, cur.DTEND.params) : undefined;
        const title = unescape(cur.SUMMARY.value);
        const uid = cur.UID?.value ?? `${title}-${start.iso}`;
        out.push({
          uid,
          title: title.replace(/\s*\[[^\]]+\]\s*$/, ""),
          start: start.iso,
          end: end?.iso,
          allDay: start.allDay,
          url: cur.URL?.value,
          location: cur.LOCATION ? unescape(cur.LOCATION.value) : undefined,
          course: courseFromTitle(title),
          kind: uid.includes("assignment") ? "assignment" : "event",
        });
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const [name, ...params] = line.slice(0, idx).split(";");
    cur[name.toUpperCase()] = { value: line.slice(idx + 1), params: params.join(";") };
  }
  return out;
}

export async function fetchCanvasFeed(): Promise<IcsEvent[]> {
  if (!config.canvasIcsUrl) throw new Error("CANVAS_ICS_URL is not set in .env");
  const res = await fetch(config.canvasIcsUrl, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Canvas feed returned HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("Canvas feed URL did not return a calendar");
  return parseIcs(text);
}

export async function syncCanvas() {
  if (!config.canvasIcsUrl) return; // not set up yet; Setup page shows it as a to-do, not a failure
  try {
    const events = await fetchCanvasFeed();
    const insert = db.query(
      `INSERT OR REPLACE INTO events (id, source, account, calendar, title, start, end, all_day, location, url, course, kind)
       VALUES ($id, 'canvas', NULL, 'Canvas', $title, $start, $end, $allDay, $location, $url, $course, $kind)`,
    );
    db.transaction(() => {
      db.exec("DELETE FROM events WHERE source = 'canvas'");
      for (const e of events) {
        insert.run({
          $id: `canvas:${e.uid}`, $title: e.title, $start: e.start, $end: e.end ?? null,
          $allDay: e.allDay ? 1 : 0, $location: e.location ?? null, $url: e.url ?? null,
          $course: e.course ?? null, $kind: e.kind,
        });
      }
    })();
    recordSync("canvas", true, events.length);
  } catch (err) {
    recordSync("canvas", false, 0, (err as Error).message);
  }
}
