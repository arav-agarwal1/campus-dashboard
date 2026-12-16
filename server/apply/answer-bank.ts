import { db } from "../db";
import { getItem } from "./queue";
import type { QueueItem } from "./types";

export type ApprovedAnswer = { id: number; question: string; answer: string; company: string; role: string; reusable: boolean };
export type DraftAnswer = { question: string; answer: string };

db.exec(`
CREATE TABLE IF NOT EXISTS answer_bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  reusable INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(question, company, role)
);
CREATE TABLE IF NOT EXISTS application_answers (
  application_id INTEGER NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  PRIMARY KEY (application_id, question)
);
`);

export class AnswerBankError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message); }
}

type Stored = Omit<ApprovedAnswer, "reusable"> & { reusable: number };
const converted = ({ reusable, ...row }: Stored): ApprovedAnswer => ({ ...row, reusable: !!reusable });
export function listApprovedAnswers() {
  return (db.query("SELECT * FROM answer_bank ORDER BY updated_at DESC, id DESC").all() as Stored[]).map(converted);
}

export function listDraftAnswers(id: number) {
  return db.query("SELECT question, answer FROM application_answers WHERE application_id = ? ORDER BY question").all(id) as DraftAnswer[];
}

export function retainDraftAnswers(id: number, answers: Record<string, string>) {
  if (!getItem(id)) return;
  const query = db.query(`INSERT INTO application_answers(application_id, question, answer) VALUES (?, ?, ?)
    ON CONFLICT(application_id, question) DO UPDATE SET answer = excluded.answer`);
  db.transaction(() => {
    for (const [question, answer] of Object.entries(answers)) query.run(id, question, answer);
  })();
}

export function removeDraftAnswers(id: number) {
  db.query("DELETE FROM application_answers WHERE application_id = ?").run(id);
}

export function approveAnswer(input: unknown, id?: number) {
  if (!input || typeof input !== "object") throw new AnswerBankError("Enter an application question and answer.");
  const value = input as Partial<ApprovedAnswer>;
  const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
  const question = text(value.question), answer = text(value.answer), company = text(value.company), role = text(value.role);
  if (!question || !answer || question.length > 1000 || answer.length > 6000 || company.length > 150 || role.length > 200) {
    throw new AnswerBankError("Enter a question up to 1,000 characters and an answer up to 6,000 characters. Keep company and role short.");
  }
  const reusable = value.reusable === true ? 1 : 0;
  if (id != null) {
    const duplicate = db.query("SELECT id FROM answer_bank WHERE question = ? AND company = ? AND role = ? AND id <> ?").get(question, company, role, id);
    if (duplicate) throw new AnswerBankError("An approved answer already uses that question and scope.", 409);
    const result = db.query(`UPDATE answer_bank SET question = ?, answer = ?, company = ?, role = ?, reusable = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(question, answer, company, role, reusable, id);
    if (!result.changes) throw new AnswerBankError("Approved answer not found.", 404);
  } else {
    db.query(`INSERT INTO answer_bank(question, answer, company, role, reusable) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(question, company, role) DO UPDATE SET answer = excluded.answer, reusable = excluded.reusable, updated_at = datetime('now')`)
      .run(question, answer, company, role, reusable);
  }
  return listApprovedAnswers();
}

export function removeApprovedAnswer(id: number) {
  db.query("DELETE FROM answer_bank WHERE id = ?").run(id);
}

export const normalizeQuestion = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Company-specific answers stay within their selected employer and role. */
export function matchingApprovedAnswers(item: QueueItem) {
  const company = normalizeQuestion(item.company), role = normalizeQuestion(item.title);
  return listApprovedAnswers().filter((entry) =>
    (!entry.company || normalizeQuestion(entry.company) === company) &&
    (!entry.role || normalizeQuestion(entry.role) === role));
}
