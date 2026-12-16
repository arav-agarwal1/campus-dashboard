import { courseCode, currentCourses } from "./courses";
import { db } from "./db";

export type StudyResource = { id: string; kind: "assignment" | "drive" | "bank"; title: string; url: string | null };
type StudyRow = { resource_kind: StudyResource["kind"] | null; resource_id: string | null; studied_at: string | null; notes: string };
export type CourseStudy = { resource: StudyResource | null; studiedAt: string | null; notes: string };

db.exec(`CREATE TABLE IF NOT EXISTS course_study (
  course TEXT PRIMARY KEY,
  resource_kind TEXT,
  resource_id TEXT,
  studied_at TEXT,
  notes TEXT NOT NULL DEFAULT ''
)`);

export const assignmentTitle = (title: string) => /\bdue\b|homework|quiz|exam|assignment|project|paper/i.test(title);

export function assignmentById(id: string) {
  const row = db.query(`SELECT e.*, d.id IS NOT NULL AS done FROM events e LEFT JOIN done_items d ON d.id = e.id WHERE e.id = ?`).get(id) as any;
  if (!row || (row.kind !== "assignment" && !(row.course && assignmentTitle(row.title)))) return null;
  return { ...row, done: !!row.done, all_day: !!row.all_day, kind: "assignment" };
}

function studyResource(course: string, kind: StudyResource["kind"], id: string): StudyResource | null {
  if (kind === "assignment") {
    const row = assignmentById(id);
    return row && courseCode(row.course ?? "") === course ? { id, kind, title: row.title, url: row.url } : null;
  }
  const table = kind === "bank" ? "bank_files" : "drive_files";
  const row = db.query(`SELECT name, url FROM ${table} WHERE id = ? AND course = ?`).get(id, course) as { name: string; url: string | null } | null;
  return row ? { id, kind, title: row.name, url: row.url } : null;
}

export function courseStudy(course: string): CourseStudy {
  const row = db.query("SELECT * FROM course_study WHERE course = ?").get(course) as StudyRow | null;
  const resource = row?.resource_kind && row.resource_id ? studyResource(course, row.resource_kind, row.resource_id) : null;
  return { resource, studiedAt: resource && row ? row.studied_at : null, notes: row?.notes ?? "" };
}

export function saveCourseStudy(course: string, input: unknown) {
  if (!currentCourses().includes(course) || !input || typeof input !== "object") return null;
  const body = input as { notes?: string; id?: string; kind?: StudyResource["kind"] };
  if ("notes" in body) {
    if (typeof body.notes !== "string" || body.notes.length > 12000) return null;
    db.query(`INSERT INTO course_study(course, notes) VALUES (?, ?)
      ON CONFLICT(course) DO UPDATE SET notes = excluded.notes`).run(course, body.notes);
  } else {
    if (typeof body.id !== "string" || !body.kind || !["assignment", "drive", "bank"].includes(body.kind) || !studyResource(course, body.kind, body.id)) return null;
    db.query(`INSERT INTO course_study(course, resource_kind, resource_id, studied_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(course) DO UPDATE SET resource_kind = excluded.resource_kind, resource_id = excluded.resource_id, studied_at = excluded.studied_at`)
      .run(course, body.kind, body.id, new Date().toISOString());
  }
  return courseStudy(course);
}
