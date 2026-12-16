import { Hono } from "hono";
import { existsSync, readFileSync, writeFileSync, renameSync, lstatSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { config } from "../config";
import { db } from "../db";
import { aiSettings } from "../ai";
import { readRanked, readTracker } from "../connectors/jobs";
import { draftAnswers, type Question } from "./answers";
import { coverLetterFile, coverLetterText, pumpDrafts, resumeFile } from "./draft";
import { AnswerBankError, approveAnswer, listApprovedAnswers, listDraftAnswers, removeApprovedAnswer, removeDraftAnswers, retainDraftAnswers } from "./answer-bank";
import { ApplicantProfileError, applicantFor, editableProfile, loadApplicant, updateApplicantProfile } from "./profile";
import { setGradOverride } from "./queue";
import type { QueueStatus } from "./types";
import { GRAD_ALTERNATIVES, graduationRetry } from "./job-fit";
import { addItem, dismissJob, dismissedJobs, getItem, listQueue, recoverInterrupted, removeItem, update } from "./queue";
import { classifyEmail, matchApp, suggestUpdates, type MailLite } from "./status";
import { emailBody } from "../connectors/mailbody";
import { appendTrackerRow, removeTrackerRows, setTrackerFields, updateTrackerRow } from "./tracker-write";
import { findVerificationLink } from "./verify";
import { saveMeta } from "./tracker-meta";
import { documents } from "../documents";
import { postingIdentity, resolveApplyUrl } from "./apply-url";
import { AutofillError, autofillContext } from "./autofill";

export const applyRoutes = new Hono();

db.exec(`CREATE TABLE IF NOT EXISTS status_dismissed (email_id TEXT PRIMARY KEY, at TEXT DEFAULT (datetime('now')));`);
// Full text of job mail whose preview is too short to classify ("Application Status Update" with an empty snippet).
db.exec(`CREATE TABLE IF NOT EXISTS mail_text (email_id TEXT PRIMARY KEY, text TEXT NOT NULL, at TEXT DEFAULT (datetime('now')));`);
recoverInterrupted();
setTimeout(pumpDrafts, 2000);

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
const trackerFile = () => join(config.jobSearchDir, "job_search_tracker.csv");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

applyRoutes.get("/profile", (c) => {
  try { return c.json(editableProfile()); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
applyRoutes.put("/profile", async (c) => {
  try { return c.json(updateApplicantProfile(await c.req.json().catch(() => null))); }
  catch (error) {
    if (error instanceof ApplicantProfileError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

applyRoutes.get("/answer-bank", (c) => c.json(listApprovedAnswers()));
applyRoutes.post("/answer-bank", async (c) => {
  try { return c.json(approveAnswer(await c.req.json().catch(() => null)), 201); }
  catch (error) {
    if (error instanceof AnswerBankError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
applyRoutes.put("/answer-bank/:answerId", async (c) => {
  try { return c.json(approveAnswer(await c.req.json().catch(() => null), Number(c.req.param("answerId")))); }
  catch (error) {
    if (error instanceof AnswerBankError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
applyRoutes.delete("/answer-bank/:answerId", (c) => {
  removeApprovedAnswer(Number(c.req.param("answerId")));
  return c.json({ ok: true });
});

applyRoutes.get("/queue", (c) => {
  const { isExample } = loadApplicant();
  // Apply package: upload-ready PDFs from the library plus location and pay from the posting.
  let docs: ReturnType<typeof documents> = [];
  try { docs = documents(); } catch { /* library unavailable: buttons fall back to the raw draft PDFs */ }
  const byRole = new Map(docs.map((d) => [`${d.company}|${d.role}`, d]));
  const trackerBySource = new Map(readTracker().apps.filter((a) => a.source).map((a) => [a.source, a]));
  const ranked = readRanked();
  const postingsByKey = new Map(ranked.map((r) => [r.key, r]));
  const postingsByUrl = new Map(ranked.flatMap((posting) => [posting.url, posting.postingUrl, posting.applyUrl].flatMap((url) =>
    url ? [[postingIdentity(url), posting] as const] : [])));
  const queue = listQueue();
  // Other roles at the same employer that were applied to or are being prepared. The dashboard only tells the user; it never blocks a draft.
  const heldAtEmployer = [...readTracker().apps.filter((a) => a.status !== "skipped").map((a) => ({ company: a.company, title: a.role })),
    ...queue.filter((q) => q.status !== "skipped").map((q) => ({ company: q.company, title: q.title }))];
  const items = queue.map((it) => {
    const others = new Set(heldAtEmployer.filter((r) => norm(r.company) === norm(it.company) && norm(r.title) !== norm(it.title)).map((r) => norm(r.title)));
    const row = trackerBySource.get(it.url);
    const doc = row ? byRole.get(`${row.company}|${row.role}`) : undefined;
    const posting = postingsByKey.get(it.job_key ?? "") ?? postingsByUrl.get(postingIdentity(it.url));
    return { ...it, resume_doc: doc?.resume ?? null, cover_doc: doc?.cover ?? null, location: posting?.location ?? row?.location ?? null,
      pay: posting?.pay ?? row?.pay ?? null, description: posting?.description ?? row?.description ?? null, rank_note: posting?.rank_note ?? null,
      grad_retry: graduationRetry(posting?.description, it.note), employer_count: others.size };
  });
  return c.json({ items, profileIsExample: isExample });
});

/** Opening and requesting tailored documents share the same application record. */
applyRoutes.post("/queue", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  let job: { job_key?: string | null; company: string; title: string; url: string; portal?: string | null } | null = null;
  if (body.job_key) {
    const r = readRanked().find((j) => j.key === body.job_key);
    if (r) job = { job_key: r.key, company: r.company, title: r.title, url: r.url, portal: r.portal };
  } else if (body.url && body.company && body.title) {
    job = { job_key: null, company: String(body.company), title: String(body.title), url: String(body.url) };
  }
  if (!job) return c.json({ error: "Unknown job" }, 400);
  if (!/^https?:\/\//i.test(job.url)) return c.json({ error: "Expected a web posting URL." }, 400);
  if (dismissedJobs().some((r) => r.job_key === job.job_key || r.url === job.url)) return c.json({ error: "This posting was removed." }, 409);
  const grad = validGrad(body.grad_override);
  if (body.grad_override && !grad) return c.json({ error: "Graduation date must be one of: " + GRAD_ALTERNATIVES.join(", ") }, 400);
  const existing = listQueue().find((r) => job.job_key && r.job_key === job.job_key) ?? listQueue().find((r) => r.url === job.url);
  const prepare = body.prepare !== false;
  const item = existing ?? addItem(job, prepare ? "queued" : "opened");
  if (grad) setGradOverride(item.id, grad);
  if (prepare) {
    if (["opened", "draft_failed"].includes(item.status) || (item.status === "skipped" && grad)) update(item.id, { status: "queued" }, "Requested document preparation");
    pumpDrafts();
  }
  return c.json(getItem(item.id) ?? item);
});

/** Reuse compiled documents, open a saved posting, or explicitly request a draft. */
function importTrackerDraft(row: ReturnType<typeof readTracker>["apps"][number], mode: "compiled" | "prepare" | "open") {
  if (!/^https?:\/\//i.test(row.source) || dismissedJobs().some((r) => r.url === row.source)) return null;
  const existing = listQueue().find((r) => r.url === row.source);
  if (existing) return { item: existing, added: false };
  const cv = row.cv_file ? resolve(config.jobSearchDir, row.cv_file.replace(/\.tex$/i, ".pdf")) : null;
  const hasCv = cv && existsSync(cv) && applicationFile(cv);
  if (!hasCv && mode === "compiled") return null;
  const key = `tracker:${row.source}`;
  const item = addItem({ job_key: key, company: row.company, title: row.role, url: row.source }, mode === "open" ? "opened" : "queued");
  if (hasCv) {
    const cl = row.cover_letter_file ? resolve(config.jobSearchDir, row.cover_letter_file.replace(/\.tex$/i, ".pdf")) : null;
    const txt = cl?.replace(/\.pdf$/i, ".txt");
    update(item.id, {
      status: "ready", fit_score: row.fit_score, verdict: row.fit_rating || null, cv_pdf: cv,
      cl_pdf: cl && existsSync(cl) && applicationFile(cl) ? cl : null,
      cl_txt: txt && existsSync(txt) && applicationFile(txt) ? txt : null,
    }, "imported from tracker (already drafted)");
  } else if (mode === "prepare") pumpDrafts();
  return { item: getItem(item.id) ?? item, added: true };
}

applyRoutes.post("/import-drafted", (c) => {
  let added = 0;
  for (const row of readTracker().apps) if (row.status === "drafted" && importTrackerDraft(row, "compiled")?.added) added++;
  return c.json({ added });
});

applyRoutes.post("/import-one", async (c) => {
  const body = await c.req.json().catch(() => null) as (TrackerIdentity & { prepare?: boolean }) | null;
  const row = body && readTracker().apps.find((app) => ["drafted", "held"].includes(app.status) && sameTrackerRow(app, body));
  const result = row && importTrackerDraft(row, body?.prepare === false ? "open" : "prepare");
  return result ? c.json(result.item) : c.json({ error: "This tracker entry has no available posting to continue." }, 404);
});

const validGrad = (v: unknown) => (typeof v === "string" && GRAD_ALTERNATIVES.includes(v) ? v : null);

applyRoutes.post("/:id/redraft", async (c) => {
  const id = Number(c.req.param("id"));
  const status = getItem(id)?.status;
  if (!status || !["draft_failed", "ready", "needs_you", "failed", "skipped"].includes(status)) return c.json({ error: "Wait for the current step to finish first." }, 409);
  const body = (await c.req.json().catch(() => ({}))) as { grad_override?: string | null };
  if (body.grad_override !== undefined) {
    const grad = body.grad_override === null ? null : validGrad(body.grad_override);
    if (body.grad_override !== null && !grad) return c.json({ error: "Graduation date must be one of: " + GRAD_ALTERNATIVES.join(", ") }, 400);
    setGradOverride(id, grad);
  }
  update(id, { status: "queued" }, status === "draft_failed" ? "re-queued for drafting" : "redrafting documents on request");
  pumpDrafts();
  return c.json({ ok: true });
});

applyRoutes.post("/dismiss-job", async (c) => {
  const { key } = await c.req.json().catch(() => ({}));
  const job = readRanked().find((r) => r.key === key);
  if (!job) return c.json({ error: "Posting not found." }, 404);
  dismissJob(job.key, job.url, { company: job.company, title: job.title, location: job.location });
  return c.json({ ok: true });
});

type TrackerIdentity = { company: string; role: string; source: string; date: string };

function sameTrackerRow(row: TrackerIdentity, target: TrackerIdentity) {
  return row.company === target.company && row.role === target.role && row.source === target.source && row.date === target.date;
}

function generatedPaths(paths: (string | null | undefined)[]) {
  const files = new Set<string>();
  for (const path of paths) {
    if (!path || ![".pdf", ".tex", ".txt"].includes(extname(path).toLowerCase())) continue;
    const full = resolve(config.jobSearchDir, path);
    const stem = full.slice(0, -extname(full).length);
    for (const ext of [".pdf", ".tex", ".txt"]) files.add(stem + ext);
  }
  return files;
}

function applicationFile(path: string, forDeletion = false) {
  const root = realpathSync(config.jobSearchDir);
  const file = realpathSync(path);
  const within = relative(root, file);
  const [folder, ...rest] = within.split(sep);
  if (!rest.length || folder === ".." || isAbsolute(within) || !statSync(file).isFile()) return null;
  if (forDeletion && (!["cvs", "resumes", "cover_letters"].includes(folder!.toLowerCase()) || lstatSync(path).isSymbolicLink())) return null;
  return file;
}

function deleteApplication(item: ReturnType<typeof getItem>, target?: TrackerIdentity) {
  const tracker = readTracker().apps;
  const belongs = (row: TrackerIdentity) => target ? sameTrackerRow(row, target) :
    !!item && row.source === item.url && norm(row.company) === norm(item.company) && norm(row.role) === norm(item.title);
  const removed = tracker.filter(belongs);
  const otherRows = tracker.filter((row) => !belongs(row));
  const others = listQueue().filter((row) => row.id !== item?.id);
  const shared = generatedPaths([
    ...otherRows.flatMap((row) => [row.cv_file, row.cover_letter_file]),
    ...others.flatMap((row) => [row.cv_pdf, row.cl_pdf, row.cl_txt]),
  ]);
  const protectedFiles = new Set([...shared].filter(existsSync).map((path) => applicationFile(path)));
  for (const path of generatedPaths([item?.cv_pdf, item?.cl_pdf, item?.cl_txt, ...removed.flatMap((row) => [row.cv_file, row.cover_letter_file])])) {
    if (shared.has(path) || !existsSync(path)) continue;
    const file = applicationFile(path, true);
    if (file && !protectedFiles.has(file)) unlinkSync(file);
  }
  if (removed.length) removeTrackerRows(trackerFile(), (row) => belongs({ company: row.company ?? "", role: row.role ?? "", source: row.source ?? "", date: row.date ?? "" }));
  db.transaction(() => {
    const url = item?.url ?? target?.source;
    if (url) dismissJob(item?.job_key ?? `removed:${url}`, url, { company: item?.company ?? target?.company, title: item?.title ?? target?.role });
    if (item) {
      removeDraftAnswers(item.id);
      removeItem(item.id);
    }
  })();
}

applyRoutes.post("/tracker/followed-up", async (c) => {
  const target = await c.req.json().catch(() => null) as TrackerIdentity | null;
  const rows = target ? readTracker().apps.filter((row) => sameTrackerRow(row, target)) : [];
  if (rows.length !== 1 || rows[0]?.status !== "applied") return c.json({ error: "Expected one submitted application." }, 404);
  if (!/\bfollow[- ]up sent\b/i.test(rows[0].notes)) {
    updateTrackerRow(trackerFile(), (row) =>
      sameTrackerRow({ company: row.company ?? "", role: row.role ?? "", source: row.source ?? "", date: row.date ?? "" }, target!),
      { note: "Follow-up sent." }, today());
  }
  return c.json({ ok: true });
});

const TRACKER_STATUSES = ["drafted", "held", "applied", "interview", "offer", "hired", "rejected", "ghosted", "withdrawn", "skipped"];

/** Manual edit of one tracker row: status and/or the full notes text. */
applyRoutes.post("/tracker/update", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { target?: TrackerIdentity; status?: string; notes?: string } | null;
  const target = body?.target;
  if (!target || ![target.company, target.role, target.source, target.date].every((v) => typeof v === "string")) return c.json({ error: "Expected a tracker entry." }, 400);
  const fields: Record<string, string> = {};
  if (body.status !== undefined) {
    if (!TRACKER_STATUSES.includes(body.status)) return c.json({ error: "Unknown status." }, 400);
    fields.status = body.status;
  }
  if (body.notes !== undefined) fields.notes = String(body.notes).replace(/[\r\n]+/g, " ").slice(0, 4000);
  if (!Object.keys(fields).length) return c.json({ ok: true });
  const ok = setTrackerFields(trackerFile(), (row) =>
    sameTrackerRow({ company: row.company ?? "", role: row.role ?? "", source: row.source ?? "", date: row.date ?? "" }, target), fields);
  return ok ? c.json({ ok: true }) : c.json({ error: "Application not found." }, 404);
});

/** Manual location and pay for a tracked application (kept in the dashboard, not the tracker CSV). */
applyRoutes.post("/tracker/meta", async (c) => {
  const b = (await c.req.json().catch(() => null)) as { target?: TrackerIdentity; location?: string; pay?: string } | null;
  if (!b?.target) return c.json({ error: "Expected a tracker entry." }, 400);
  saveMeta(b.target, { location: b.location, pay: b.pay });
  return c.json({ ok: true });
});

/** Set one status on several tracker rows (e.g. close out applications with no reply). */
applyRoutes.post("/tracker/bulk-status", async (c) => {
  const b = (await c.req.json().catch(() => null)) as { targets?: TrackerIdentity[]; status?: string; note?: string } | null;
  if (!b?.targets?.length || !b.status || !TRACKER_STATUSES.includes(b.status)) return c.json({ error: "Expected targets and a status." }, 400);
  let n = 0;
  for (const target of b.targets) {
    if (updateTrackerRow(trackerFile(), (row) =>
      sameTrackerRow({ company: row.company ?? "", role: row.role ?? "", source: row.source ?? "", date: row.date ?? "" }, target),
    { status: b.status, note: b.note ?? `Marked ${b.status} from the dashboard.` }, today())) n++;
  }
  return c.json({ ok: true, updated: n });
});

/** Manually add an application you submitted outside the dashboard. */
applyRoutes.post("/tracker/add", async (c) => {
  const b = (await c.req.json().catch(() => null)) as { company?: string; role?: string; source?: string; status?: string; notes?: string; channel?: string } | null;
  const company = b?.company?.trim(), role = b?.role?.trim();
  if (!company || !role) return c.json({ error: "Company and role are required." }, 400);
  const status = b?.status && TRACKER_STATUSES.includes(b.status) ? b.status : "applied";
  appendTrackerRow(trackerFile(), {
    date: today(), company, role, status, source: b?.source?.trim() ?? "", channel: b?.channel?.trim() || "Manual",
    notes: (b?.notes?.trim() || `Added manually ${today()}.`).replace(/[\r\n]+/g, " "),
  });
  return c.json({ ok: true });
});

applyRoutes.post("/tracker/delete", async (c) => {
  const target = (await c.req.json().catch(() => null)) as TrackerIdentity | null;
  if (!target || ![target.company, target.role, target.source, target.date].every((value) => typeof value === "string")) {
    return c.json({ error: "Expected a tracker entry." }, 400);
  }
  const matches = readTracker().apps.filter((row) => sameTrackerRow(row, target));
  if (!matches.length) return c.json({ error: "Application not found." }, 404);
  if (matches.length > 1) return c.json({ error: "Multiple tracker rows match. Resolve the duplicates before deleting." }, 409);
  const item = target.source ? getItem(listQueue().find((row) => row.url === target.source && norm(row.company) === norm(target.company) && norm(row.title) === norm(target.role))?.id ?? -1) : null;
  if (item && ["drafting", "filling"].includes(item.status)) return c.json({ error: "Wait for preparation to finish or close the application tab first." }, 409);
  deleteApplication(item, target);
  return c.json({ ok: true, id: item?.id ?? null });
});

applyRoutes.delete("/:id", (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ ok: true });
  if (["drafting", "filling"].includes(item.status)) return c.json({ error: "Wait for preparation to finish or close the application tab first." }, 409);
  deleteApplication(item);
  return c.json({ ok: true });
});

/** Profile, approved answers and (for an application tab) its documents, for the desktop Autofill button. */
applyRoutes.get("/autofill", (c) => {
  const id = Number(c.req.query("application") ?? "") || null;
  try { return c.json(autofillContext(id)); }
  catch (error) {
    if (error instanceof AutofillError) return c.json({ error: error.message }, 409);
    throw error;
  }
});

/** The employer's own application page for this posting (job board listings are looked up), else the listing. */
applyRoutes.get("/:id/open-url", async (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "Application was removed." }, 404);
  const posting = readRanked().find((job) => job.key === item.job_key || job.url === item.url);
  return c.json(await resolveApplyUrl(posting ?? item));
});

applyRoutes.get("/:id/status", (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "Application was removed." }, 404);
  return c.json({ status: item.status, note: item.note });
});

/** Everything the desktop app needs to fill the form. Never a password: account sign-ins are left to the applicant. */
applyRoutes.get("/:id/payload", (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "not found" }, 404);
  if (loadApplicant().isExample) return c.json({ error: "Add your applicant profile in data/applicant.json before filling a live application." }, 409);
  return c.json({
    item,
    applicant: applicantFor(item.portal, item.grad_override),
    files: { resume: resumeFile(item.cv_pdf), cover_letter: coverLetterFile(item.cl_pdf, ".pdf") },
    coverLetterText: coverLetterText(item) ?? null,
  });
});

applyRoutes.get("/:id/answers", (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "Application not found." }, 404);
  return c.json({ drafts: listDraftAnswers(item.id), company: item.company, role: item.title });
});
applyRoutes.post("/:id/answers", async (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "not found" }, 404);
  const raw = await c.req.text();
  if (raw.length > 32_768) return c.json({ error: "Too many application question details." }, 413);
  let questions: Question[] | undefined;
  try { questions = JSON.parse(raw)?.questions; }
  catch { return c.json({ error: "Expected valid application questions." }, 400); }
  const freeText = Array.isArray(questions) ? questions.filter((q) => q && typeof q.label === "string" && (q.type === "text" || q.type === "textarea")) : [];
  const answers = await draftAnswers(item, freeText);
  retainDraftAnswers(item.id, answers);
  const ai = aiSettings();
  update(item.id, {}, `drafted ${Object.keys(answers).length} answer(s) with ${ai.provider}/${ai.models[ai.provider].answer}`);
  return c.json({ answers });
});

/** Statuses the desktop app may report. Drafting states and "submitted" are set only by the server. */
const PROGRESS_STATUSES = ["opened", "filling", "needs_you", "ready", "failed"];

/** Progress from the desktop app: status changes and log lines. */
applyRoutes.post("/:id/progress", async (c) => {
  const id = Number(c.req.param("id"));
  const b = (await c.req.json().catch(() => ({}))) as { status?: unknown; line?: unknown; note?: unknown };
  if (!getItem(id)) return c.json({ error: "Application was removed." }, 404);
  if (b.status !== undefined && !PROGRESS_STATUSES.includes(b.status as string)) return c.json({ error: "Unknown status." }, 400);
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
  update(id, { ...(b.status ? { status: b.status as QueueStatus } : {}), ...(b.note !== undefined ? { note: text(b.note, 2000) ?? null } : {}) }, text(b.line, 500));
  return c.json({ ok: true });
});

/** Mark submitted: queue, tracker (status applied) and the scraper's seen list. */
applyRoutes.post("/:id/submitted", (c) => {
  const item = getItem(Number(c.req.param("id")));
  if (!item) return c.json({ error: "not found" }, 404);
  if (item.status === "submitted") return c.json({ ok: true });
  const note = `SUBMITTED via dashboard (${item.ats}).`;
  const file = trackerFile();
  let tracked = false;
  if (existsSync(file)) {
    tracked = updateTrackerRow(file, (r) => r.source === item.url, { status: "applied", note }, today());
    if (!tracked) tracked = updateTrackerRow(file, (r) => !/^https?:\/\//i.test(r.source ?? "") && norm(r.company) === norm(item.company) && norm(r.role) === norm(item.title), { status: "applied", note }, today());
  }
  if (!tracked) {
    appendTrackerRow(file, {
      date: today(), company: item.company, role: item.title, role_type: "Internship", channel: `Company careers portal (${item.ats})`,
      status: "applied", fit_rating: item.fit_score != null ? `${item.fit_score}/100` : "", notes: `${today()}: ${note}`,
      cv_file: item.cv_pdf ? item.cv_pdf.replace(config.jobSearchDir + "/", "").replace(/\.pdf$/, ".tex") : "",
      cover_letter_file: item.cl_pdf ? item.cl_pdf.replace(config.jobSearchDir + "/", "").replace(/\.pdf$/, ".tex") : "",
      source: item.url,
    });
    tracked = true;
  }
  if (item.job_key && !item.job_key.startsWith("tracker:")) markSeenApplied(item.job_key);
  update(item.id, { status: "submitted" }, "submitted");
  return c.json({ ok: true, tracked });
});

/** Set one entry's status in seen_jobs.json (parsed and rewritten whole, the same way the feed refresh writes it). */
function markSeenApplied(key: string) {
  const file = join(config.jobSearchDir, "job_scraper", "seen_jobs.json");
  if (!existsSync(file)) return;
  const root = JSON.parse(readFileSync(file, "utf8"));
  const seen = root?.seen ?? root;
  const row = seen && typeof seen === "object" && Object.hasOwn(seen, key) ? seen[key] : null;
  if (!row || typeof row !== "object" || row.status === "applied") return;
  row.status = "applied";
  row.applied_at = new Date().toISOString();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(root, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Serve an application's PDFs to the review tab. Only files inside the job-search workspace. */
applyRoutes.get("/:id/file/:kind", (c) => {
  const item = getItem(Number(c.req.param("id")));
  const path = c.req.param("kind") === "cover_letter" ? item?.cl_pdf : item?.cv_pdf;
  if (!path || !existsSync(path) || !applicationFile(path)) return c.text("Not found", 404);
  return new Response(Bun.file(path), { headers: { "content-type": "application/pdf", "content-disposition": "inline" } });
});

applyRoutes.get("/verify-link", async (c) => {
  const since = c.req.query("since") ?? new Date(Date.now() - 15 * 60_000).toISOString();
  return c.json({ link: await findVerificationLink(since, c.req.query("host") ?? undefined) });
});

// ---------- status sync from job emails ----------
function currentSuggestions() {
  const mails = db.query(
    `SELECT e.id, e.from_addr, e.subject, trim(COALESCE(e.snippet, '') || ' ' || COALESCE(t.text, '')) AS snippet, e.date, e.category FROM emails e
     LEFT JOIN mail_text t ON t.email_id = e.id
     WHERE e.date >= datetime('now', '-60 days') AND e.id NOT IN (SELECT email_id FROM status_dismissed)
     ORDER BY e.date DESC LIMIT 400`,
  ).all() as MailLite[];
  const apps = readTracker().apps.map((a) => ({ company: a.company, role: a.role, status: a.status, source: a.source, last_update: a.last_update }));
  return suggestUpdates(mails, apps);
}

const SUGGESTED_STATUSES = ["applied", "interview", "offer", "rejected"];

/** Move the one tracker row the email is about. Rows are matched on company, role and (when known) posting link. */
function applySuggestion(b: { emailId?: unknown; company?: unknown; role?: unknown; source?: unknown; suggestedStatus?: unknown; subject?: unknown }) {
  if (typeof b.emailId !== "string" || typeof b.company !== "string" || typeof b.role !== "string" ||
    typeof b.suggestedStatus !== "string" || !SUGGESTED_STATUSES.includes(b.suggestedStatus)) return false;
  const status = b.suggestedStatus, subject = String(b.subject ?? "").replace(/[\r\n"]+/g, " ").slice(0, 160);
  const source = typeof b.source === "string" ? b.source : null;
  const matches = readTracker().apps.filter((r) => r.company === b.company && r.role === b.role && (source == null || r.source === source));
  const ok = matches.length === 1 && updateTrackerRow(trackerFile(), (r) => r.company === b.company && r.role === b.role && (source == null || r.source === source),
    { status, note: `${status.toUpperCase()} per email "${subject}".` }, today());
  db.query("INSERT OR IGNORE INTO status_dismissed (email_id) VALUES (?)").run(b.emailId);
  return ok;
}

/**
 * Previews are often empty or cut before the verdict ("After careful consideration, we have decided not to mo…").
 * For job mail about a tracked, still-open application whose preview says nothing decisive, read the full body once.
 */
async function loadJobMailText() {
  const open = readTracker().apps.filter((a) => ["drafted", "held", "applied", "interview"].includes(a.status))
    .map((a) => ({ company: a.company, role: a.role, status: a.status, source: a.source, last_update: a.last_update }));
  if (!open.length) return;
  const mails = db.query(
    `SELECT id, from_addr, subject, snippet, date FROM emails
     WHERE tag = 'jobs' AND date >= datetime('now', '-60 days')
       AND id NOT IN (SELECT email_id FROM status_dismissed) AND id NOT IN (SELECT email_id FROM mail_text)
     ORDER BY date DESC LIMIT 60`,
  ).all() as MailLite[];
  for (const m of mails) {
    const verdict = classifyEmail(m)?.status;
    if ((verdict && verdict !== "applied") || !matchApp(m, open)) continue;
    let text = "";
    try { text = (await emailBody(m.id)).body.replace(/\s+/g, " ").slice(0, 3000); } catch { /* body not downloaded yet: retry next sync */ continue; }
    db.query("INSERT OR REPLACE INTO mail_text (email_id, text) VALUES (?, ?)").run(m.id, text);
  }
}

/** Runs after each mail sync: moves tracker rows forward from job emails (inbox, spam, trash, every folder). */
export async function autoApplyStatusUpdates(): Promise<number> {
  if (process.env.STATUS_AUTO_APPLY === "false") return 0;
  let n = 0;
  try { await loadJobMailText(); } catch (e) { console.error("[status] body lookup failed:", (e as Error).message); }
  try {
    // Spam and trash are only suggested: a forged "unfortunately…" email must not close an application on its own.
    for (const s of currentSuggestions()) if (!s.unverified && applySuggestion(s)) { n++; console.log(`[status] ${s.company}: ${s.currentStatus} → ${s.suggestedStatus} ("${s.subject}")`); }
  } catch (e) { console.error("[status] auto-apply failed:", (e as Error).message); }
  return n;
}

applyRoutes.get("/status-suggestions", (c) => c.json(currentSuggestions()));

applyRoutes.post("/status-suggestions/apply", async (c) => {
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return c.json({ error: "Expected a suggestion." }, 400);
  return c.json({ ok: applySuggestion(b) });
});

applyRoutes.post("/status-suggestions/dismiss", async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { emailId?: unknown };
  if (typeof b.emailId !== "string" || !b.emailId) return c.json({ error: "Expected an email." }, 400);
  db.query("INSERT OR IGNORE INTO status_dismissed (email_id) VALUES (?)").run(b.emailId);
  return c.json({ ok: true });
});
