// Reads macOS Calendar's local store (iCloud, Exchange, "Found in Mail" and other accounts set up in Calendar.app).
// Needs Full Disk Access for the process running the server, the same as the Apple Mail connector.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { db, recordSync } from "../db";
import { courseCode } from "../courses";

const DB_PATHS = [
  join(homedir(), "Library", "Group Containers", "group.com.apple.calendar", "Calendar.sqlitedb"),
  join(homedir(), "Library", "Calendars", "Calendar.sqlitedb"),
];
const EPOCH_2001 = 978307200; // Core Data timestamps count seconds from 2001-01-01 UTC

/** Store types worth reading: 0 local, 1 Exchange, 2 CalDAV/iCloud, 5 "Other" (Found in Mail / Natural Language). */
const STORE_TYPES = [0, 1, 2, 5];
/** Calendars that are noise or come from another connector (Canvas has its own feed). */
const SKIP_CALENDAR = /holiday|birthday|reminder|canvas|^default$/i;
/** Titles that are never worth showing. */
const SKIP_TITLE = /^(canceled|cancelled)\b|birthday|^holiday\b/i;
const DAYS_BACK = 2;
const DAYS_AHEAD = 60;

type Row = {
  id: number; title: string | null; start: number; end: number | null; all_day: number; calendar: string;
  location: string | null; url: string | null; occurrence: number | null;
};

function iso(secs: number, allDay: boolean) {
  const d = new Date((secs + EPOCH_2001) * 1000);
  return allDay ? d.toISOString().slice(0, 10) : d.toISOString();
}

export function readAppleCalendar(): Row[] {
  const path = DB_PATHS.find((p) => existsSync(p));
  if (!path) throw new Error("Calendar data not found. Open Calendar.app once, and give the dashboard Full Disk Access.");
  const d = new Database(path, { readonly: true });
  try {
    const now = Date.now() / 1000 - EPOCH_2001;
    const from = now - DAYS_BACK * 86400, to = now + DAYS_AHEAD * 86400;
    const base = `
      FROM CalendarItem i
      JOIN Calendar c ON c.ROWID = i.calendar_id
      JOIN Store s ON s.ROWID = c.store_id
      LEFT JOIN Location l ON l.ROWID = i.location_id
      WHERE s.type IN (${STORE_TYPES.join(",")}) AND COALESCE(s.disabled, 0) = 0
        AND i.summary IS NOT NULL AND COALESCE(i.status, 0) != 3   -- 3 = canceled
        AND COALESCE(i.invitation_status, 0) != 2                  -- 2 = declined`;
    const cols = `i.ROWID AS id, i.summary AS title, i.all_day AS all_day,
      CASE WHEN s.type = 1 AND c.title = 'Calendar' THEN 'Outlook' ELSE c.title END AS calendar, l.title AS location, i.url AS url`;
    // One-off events straight from CalendarItem; repeating ones from the occurrence cache.
    const single = d.query(`SELECT ${cols}, i.start_date AS start, i.end_date AS end, NULL AS occurrence ${base}
        AND NOT EXISTS (SELECT 1 FROM Recurrence r WHERE r.owner_id = i.ROWID)
        AND i.end_date >= $from AND i.start_date <= $to`).all({ $from: from, $to: to }) as Row[];
    const repeating = d.query(`SELECT DISTINCT ${cols}, o.occurrence_start_date AS start, o.occurrence_end_date AS end, o.occurrence_date AS occurrence
        FROM OccurrenceCache o JOIN CalendarItem i ON i.ROWID = o.event_id
        JOIN Calendar c ON c.ROWID = i.calendar_id JOIN Store s ON s.ROWID = c.store_id LEFT JOIN Location l ON l.ROWID = i.location_id
        WHERE s.type IN (${STORE_TYPES.join(",")}) AND COALESCE(s.disabled, 0) = 0 AND i.summary IS NOT NULL
          AND COALESCE(i.status, 0) != 3 AND COALESCE(i.invitation_status, 0) != 2
          AND EXISTS (SELECT 1 FROM Recurrence r WHERE r.owner_id = i.ROWID)
          AND o.occurrence_start_date BETWEEN $from AND $to`).all({ $from: from, $to: to }) as Row[];
    return [...single, ...repeating].filter((r) => !SKIP_CALENDAR.test(r.calendar) && !SKIP_TITLE.test(r.title ?? ""));
  } finally {
    d.close();
  }
}

export async function syncAppleCalendar() {
  const src = "applecal";
  try {
    const rows = readAppleCalendar();
    const ins = db.query(
      `INSERT OR REPLACE INTO events (id, source, account, calendar, title, start, end, all_day, location, url, course, kind)
       VALUES ($id, 'apple', NULL, $calendar, $title, $start, $end, $allDay, $location, $url, $course, 'event')`,
    );
    db.transaction(() => {
      db.query("DELETE FROM events WHERE source = 'apple'").run();
      for (const r of rows) {
        const allDay = !!r.all_day;
        const title = r.title!.trim();
        ins.run({
          $id: `apple:${r.id}:${r.occurrence ?? r.start}`, $calendar: r.calendar, $title: title,
          $start: iso(r.start, allDay), $end: r.end != null ? iso(r.end, allDay) : null, $allDay: allDay ? 1 : 0,
          $location: r.location || null, $url: r.url || null, $course: courseCode(title),
        });
      }
    })();
    recordSync(src, true, rows.length);
  } catch (e) {
    recordSync(src, false, 0, (e as Error).message);
  }
}
