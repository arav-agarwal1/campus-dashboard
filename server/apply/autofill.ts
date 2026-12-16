// What the desktop Autofill button fills a page with: the applicant profile, approved answers and, when the tab
// belongs to an application, that application's documents. Never the portal password.
import { listApprovedAnswers, normalizeQuestion, type ApprovedAnswer } from "./answer-bank";
import { coverLetterFile, coverLetterText, resumeFile } from "./draft";
import { applicantFor, loadApplicant } from "./profile";
import { getItem } from "./queue";
import { statSync } from "node:fs";
import { extname } from "node:path";
import { config } from "../config";

/**
 * Approved answers that may be reused here, keyed by question. Company- or role-scoped answers only apply to their
 * own application; when several match, the most specific one wins.
 */
export function reusableAnswers(entries: ApprovedAnswer[], job?: { company: string; title: string } | null) {
  const company = job ? normalizeQuestion(job.company) : null, role = job ? normalizeQuestion(job.title) : null;
  const specificity = (e: ApprovedAnswer) => Number(!!e.company) + Number(!!e.role);
  const chosen = new Map<string, ApprovedAnswer>();
  for (const e of entries) {
    if (!e.reusable) continue;
    if (e.company && normalizeQuestion(e.company) !== company) continue;
    if (e.role && normalizeQuestion(e.role) !== role) continue;
    const key = normalizeQuestion(e.question), prev = chosen.get(key);
    if (!prev || specificity(e) > specificity(prev)) chosen.set(key, e);
  }
  return Object.fromEntries([...chosen.values()].map((e) => [e.question, e.answer]));
}

export class AutofillError extends Error {}

function baseResume() {
  const path = config.baseResume;
  try { return path && extname(path).toLowerCase() === ".pdf" && statSync(path).isFile() ? path : null; }
  catch { return null; }
}

export function autofillContext(applicationId?: number | null) {
  const { isExample } = loadApplicant();
  if (isExample) throw new AutofillError("Add your details in Jobs → Application profile before using Autofill.");
  const item = applicationId ? getItem(applicationId) : null;
  // Approved answers only: unreviewed AI drafts are never typed into a form.
  const answers = reusableAnswers(listApprovedAnswers(), item ? { company: item.company, title: item.title } : null);
  return {
    application: item ? { id: item.id, company: item.company, title: item.title, status: item.status } : null,
    applicant: applicantFor(item?.portal, item?.grad_override),
    answers,
    files: item ? { resume: resumeFile(item.cv_pdf) ?? baseResume(), cover_letter: coverLetterFile(item.cl_pdf, ".pdf") } : { resume: null, cover_letter: null },
    coverLetterText: item ? coverLetterText(item) ?? null : null,
  };
}
