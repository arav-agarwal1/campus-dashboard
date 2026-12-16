import { config } from "./config";
import { db } from "./db";

/**
 * What counts as a course:
 * - The code uses one of your school's subject prefixes (COURSE_SUBJECTS in .env; a common default list otherwise),
 *   so a club name like "ACM 2026" or "IMG 3196" photo names never count.
 * - It is one you are taking now: it appears in Canvas or Google Calendar events within the current term window,
 *   or in CURRENT_COURSES (.env) as a seed until Canvas is connected.
 * - The study bank (a shared folder of past material) never creates courses; it only adds past material for current ones.
 */
const DEFAULT_SUBJECTS = `ACCT AE AS APPH ARBC ARCH BIOS BIOL BMED BC CHBE CHEM CHIN CP CEE COA COE CX CS CSE
  DS EAS ECE ECON ENGL FREN GRMN HIST HTS HUM ID ISYE INTA JAPN KOR LATN LING LMC MGT MSE MATH ME MP MSL MUSI NEUR NRE
  NS PERS PHIL PHYS POL PTFE PSYC PUBP RUSS SOC SPAN STAT VIP`;
export const COURSE_SUBJECTS = new Set((config.courseSubjects.length ? config.courseSubjects.join(" ") : DEFAULT_SUBJECTS)
  .toUpperCase().split(/[\s,]+/).filter(Boolean));

const CODE = /(?<![A-Za-z])([A-Za-z]{2,4})[\s\-_]?(\d{3,4})(?!\d)/g;

/** First valid course code in a title or filename, e.g. "CS 1332 — Exam 4" → "CS 1332". */
export function courseCode(text: string): string | null {
  for (const m of text.matchAll(CODE)) {
    const subj = m[1].toUpperCase();
    if (COURSE_SUBJECTS.has(subj)) return `${subj} ${m[2]}`;
  }
  return null;
}

/** Courses you are taking this term. */
export function currentCourses(): string[] {
  const set = new Set(config.currentCourses.map((c) => courseCode(c)).filter(Boolean) as string[]);
  const rows = db.query(
    `SELECT DISTINCT course FROM events WHERE course IS NOT NULL
       AND date(start) BETWEEN date('now', '-120 days') AND date('now', '+120 days')`,
  ).all() as { course: string }[];
  for (const r of rows) { const c = courseCode(r.course); if (c) set.add(c); }
  return [...set].sort();
}
