import "./config"; // loads .env before any module reads process.env
import { editJobSource } from "./job-source";
import { jobSourceRevision } from "./job-source-store";
import { fittingGradDates } from "./apply/job-fit";
import { metaKey, readMeta } from "./apply/tracker-meta";
import { documents, libraryDir, libraryFile } from "./documents";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { config, setEnvValue } from "./config";
import { ensureJobSearchWorkspace } from "./job-workspace";
import { db } from "./db";
import { accountInfo, accounts, authUrl, handleCallback, loadClient, removeAccount } from "./connectors/google";
import { dismissedJobs, listQueue } from "./apply/queue";
import { MAX_POSTING_AGE_DAYS, PIPELINE, ageDays, feedPriority, freshJobs, readRanked, readTracker, type RankedJob } from "./connectors/jobs";
import { runChecks } from "./doctor";
import { courseCode, currentCourses } from "./courses";
import { assignmentById, assignmentTitle, courseStudy, saveCourseStudy, type CourseStudy } from "./course-workspace";
import { classifyEmail, matchRecruitingMessage, type MailLite } from "./apply/status";
import { applyRoutes } from "./apply/routes";
import { postingIdentity, resolvePosting } from "./apply/apply-url";
import { dedupeListings, roleMatcher } from "./job-dedupe";
import { appliedRoleRefs, dismissedRoleRefs } from "./applied-roles";
import { cancelJobSearch, jobSearchStatus, isFromLastRun, lastDiscoveryRuns, restoreJob, startJobSearch } from "./jobsearch";
import { aiSettings, aiUsage, updateAiSettings } from "./ai";
import { accountUsageLimits } from "./usage-limits";
import { explainJobFit } from "./apply/job-fit";
import { loadApplicant } from "./apply/profile";
import { todayJobActions } from "./today-actions";
import { ProfileMemoryError, readProfileMemory, saveProfileMemory } from "./profile-memory";
import { formatHourly, lowPayReason, postingPay, type HourlyPay } from "./job-quality";
import { currentPreferences, preferenceNudge } from "./job-learning";

const toTime = (s: string) => new Date(s.length === 10 ? `${s}T00:00:00` : s).getTime();
import { emailBody } from "./connectors/mailbody";
import { jobs, startScheduler, syncAll } from "./sync";
import { handshakePlan, handshakeSummary, ingestDetails as ingestHandshakeDetails, ingestSearch as ingestHandshakeSearch, parseSearchCapture as parseHandshakeSearch } from "./handshake";

const app = new Hono();

// Local-only hardening: reject DNS-rebinding hosts, and require a custom header on writes
// so other websites open in the browser can't trigger actions on this server.
app.use("*", async (c, next) => {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return c.text("Forbidden host", 403);
  if (c.req.method !== "GET" && c.req.header("x-dashboard") !== "1") return c.text("Missing x-dashboard header", 403);
  await next();
});

const iso = (d: Date) => d.toISOString();
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);

app.get("/api/health", (c) => c.json({ ok: true, time: new Date().toISOString() }));

app.get("/api/ai", (c) => c.json({ ...aiSettings(), usage: aiUsage() }));
app.get("/api/ai/limits", async (c) => c.json(await accountUsageLimits(c.req.query("refresh") === "1")));
app.post("/api/ai/settings", async (c) => {
  try { return c.json(updateAiSettings(await c.req.json().catch(() => ({})))); }
  catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/api/ai/profile", (c) => c.json(readProfileMemory()));
app.post("/api/ai/profile", async (c) => {
  try { return c.json(saveProfileMemory(await c.req.json().catch(() => null)), 201); }
  catch (e) { if (e instanceof ProfileMemoryError) return c.json({ error: e.message }, e.status); throw e; }
});
app.put("/api/ai/profile/:id", async (c) => {
  try { return c.json(saveProfileMemory(await c.req.json().catch(() => null), c.req.param("id"))); }
  catch (e) { if (e instanceof ProfileMemoryError) return c.json({ error: e.message }, e.status); throw e; }
});

app.get("/api/status", (c) => c.json({
  sync: db.query("SELECT * FROM sync_status ORDER BY source").all(),
  accounts: accounts().map((a) => a.email),
  accountInfo: accountInfo(),
  canvasConfigured: !!config.canvasIcsUrl,
  googleClient: (() => { try { return !!loadClient(); } catch { return false; } })(),
}));

const eventsBetween = (from: string, to: string) =>
  (db.query(
    `SELECT e.*, (d.id IS NOT NULL) AS done FROM events e LEFT JOIN done_items d ON d.id = e.id
     WHERE e.start < $to AND COALESCE(e.end, e.start) >= $from ORDER BY e.start`,
  ).all({ $from: from, $to: to }) as any[]).map((e) => ({ ...e, done: !!e.done, all_day: !!e.all_day }));

app.get("/api/events", (c) => {
  const from = c.req.query("from") ?? iso(startOfDay());
  const to = c.req.query("to") ?? iso(addDays(startOfDay(), 7));
  return c.json(eventsBetween(from, to));
});

db.exec("CREATE TABLE IF NOT EXISTS job_action_dismissed (key TEXT PRIMARY KEY, at TEXT DEFAULT (datetime('now')))");
app.post("/api/today/dismiss", async (c) => {
  const { keys } = (await c.req.json().catch(() => ({}))) as { keys?: string[] };
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) return c.json({ error: "Expected keys." }, 400);
  const ins = db.query("INSERT OR IGNORE INTO job_action_dismissed (key) VALUES (?)");
  db.transaction(() => { for (const k of keys) ins.run(k); })();
  return c.json({ ok: true });
});

/** Sources that are failing or have gone quiet longer than a few of their sync intervals. */
app.get("/api/sync-health", (c) => {
  const limits: [RegExp, number, string][] = [
    [/^applemail:/, 20, "Apple Mail"], [/^gmail:/, 30, "Gmail"], [/^calendar:/, 60, "Google Calendar"],
    [/^applecal/, 30, "Apple Calendar"], [/^canvas/, 180, "Canvas"], [/^drive:/, 180, "Google Drive"],
  ];
  const rows = db.query("SELECT source, last_ok, last_error, last_run FROM sync_status").all() as { source: string; last_ok: string | null; last_error: string | null; last_run: string | null }[];
  const problems = rows.flatMap((r) => {
    const rule = limits.find(([re]) => re.test(r.source));
    if (!rule) return [];
    const account = r.source.includes(":") ? r.source.slice(r.source.indexOf(":") + 1) : "";
    const label = account ? `${rule[2]} (${account})` : rule[2];
    const staleMin = r.last_ok ? (Date.now() - Date.parse(r.last_ok)) / 60_000 : Infinity;
    const failing = !!r.last_error && (!r.last_ok || (r.last_run ?? "") > r.last_ok);
    if (failing) return [{ source: r.source, label, problem: r.last_error!.slice(0, 160) }];
    if (staleMin > rule[1] * 3) return [{ source: r.source, label, problem: r.last_ok ? `No successful sync in ${Math.round(staleMin / 60)}h` : "Never synced" }];
    return [];
  });
  return c.json({ problems });
});

app.get("/api/today", (c) => {
  const today = startOfDay();
  const agenda = eventsBetween(iso(today), iso(addDays(today, 2))).filter((e: any) => e.kind === "event" && !e.done);
  const courses = new Set(currentCourses());
  const due = (db.query(
    `SELECT e.*, (d.id IS NOT NULL) AS done FROM events e LEFT JOIN done_items d ON d.id = e.id
     WHERE (e.kind = 'assignment' OR (e.course IS NOT NULL AND e.source IN ('google', 'apple'))) AND d.id IS NULL
       AND e.start >= $from AND e.start < $to ORDER BY e.start`,
  ).all({ $from: iso(addDays(today, -120)), $to: iso(addDays(today, 8)) }) as any[])
    .filter((e) => (e.kind === "assignment" || (e.course && assignmentTitle(e.title))) &&
      (e.start >= iso(addDays(today, -3)) || courses.has(courseCode(e.course ?? "") ?? "")))
    .map((e) => ({ ...e, done: !!e.done, all_day: !!e.all_day, kind: "assignment" }));
  const mutedNow = mutedSet();
  const mail = (db.query(
    `SELECT * FROM emails WHERE unread = 1 AND tag NOT IN ('news','social')
       AND (important = 1 OR tag IN ('school','jobs') OR account = $school)
     ORDER BY date DESC LIMIT 200`,
  ).all({ $school: config.schoolEmail }) as any[]).filter((m) => !isMuted(m.from_addr, mutedNow)).slice(0, 12);
  const { apps } = readTracker();
  const hidden = new Set((db.query("SELECT key FROM job_action_dismissed").all() as { key: string }[]).map((r) => r.key));
  const jobActions = todayJobActions(listQueue(), apps, today).filter((a) => !hidden.has(a.key));
  return c.json({ agenda, due, mail, jobActions });
});

db.exec("CREATE TABLE IF NOT EXISTS muted_senders (address TEXT PRIMARY KEY, at TEXT)");
function mailAddress(from: string | null | undefined) {
  const f = String(from ?? "").trim();
  return (f.match(/<([^>]+)>/)?.[1] ?? f).trim().toLowerCase();
}
function mutedSet() {
  return new Set((db.query("SELECT address FROM muted_senders").all() as { address: string }[]).map((r) => r.address));
}
function isMuted(from: string | null | undefined, muted: Set<string>) {
  if (!muted.size) return false;
  const addr = mailAddress(from);
  const at = addr.lastIndexOf("@");
  return muted.has(addr) || (at >= 0 && muted.has(addr.slice(at)));
}
function muteKey(body: any) {
  const raw = String(body?.address ?? "").trim().toLowerCase();
  const key = raw.startsWith("@") ? raw : mailAddress(raw);
  return key.length > 1 && key.length < 320 ? key : null;
}

app.post("/api/mail/mute", async (c) => {
  const key = muteKey(await c.req.json().catch(() => ({})));
  if (!key) return c.json({ error: "Missing address" }, 400);
  db.query("INSERT OR IGNORE INTO muted_senders (address, at) VALUES ($a, $at)").run({ $a: key, $at: new Date().toISOString() });
  return c.json({ ok: true, address: key });
});

app.post("/api/mail/unmute", async (c) => {
  const key = muteKey(await c.req.json().catch(() => ({})));
  if (!key) return c.json({ error: "Missing address" }, 400);
  db.query("DELETE FROM muted_senders WHERE address = $a").run({ $a: key });
  return c.json({ ok: true, address: key });
});

app.get("/api/mail/muted", (c) => c.json(db.query("SELECT address, at FROM muted_senders ORDER BY at DESC").all()));

app.get("/api/emails", (c) => {
  const tag = c.req.query("tag") ?? "all";
  const query = (c.req.query("q") ?? "").trim().slice(0, 200);
  const unread = c.req.query("unread") === "1" ? 1 : 0;
  const account = c.req.query("account") ?? "";
  const showNews = c.req.query("news") === "1";
  const params = { $query: query, $unread: unread, $account: account };
  const filters = `($unread = 0 OR unread = 1) AND ($account = '' OR account = $account)
    AND ($query = '' OR instr(lower(COALESCE(from_addr, '') || ' ' || COALESCE(subject, '') || ' ' || COALESCE(snippet, '')), lower($query)) > 0)`;
  const muted = mutedSet();
  const rows = (db.query(`SELECT * FROM emails WHERE ${filters} ORDER BY date DESC`).all(params) as any[]).filter((m) => !isMuted(m.from_addr, muted));
  const byTag = new Map<string, { tag: string; n: number; unread: number }>();
  for (const m of rows) {
    const t = byTag.get(m.tag) ?? { tag: m.tag, n: 0, unread: 0 };
    t.n++; t.unread += m.unread ? 1 : 0;
    byTag.set(m.tag, t);
  }
  const counts = [...byTag.values()].sort((a, b) => a.tag.localeCompare(b.tag));
  const collapse = tag === "all" && !showNews;
  const hiddenNews = collapse ? (byTag.get("news")?.n ?? 0) : 0;
  const emails = rows.filter((m) => (tag === "all" ? !collapse || m.tag !== "news" : m.tag === tag)).slice(0, 200);
  const accounts = (db.query("SELECT DISTINCT account FROM emails ORDER BY account").all() as { account: string }[]).map((row) => row.account);
  return c.json({ emails, counts, accounts, hiddenNews });
});

app.get("/api/courses", (c) => {
  const assignments = (db.query(
    `SELECT e.*, (d.id IS NOT NULL) AS done FROM events e LEFT JOIN done_items d ON d.id = e.id
     WHERE e.source = 'canvas' ORDER BY e.start`,
  ).all() as any[]).map((e) => ({ ...e, done: !!e.done, all_day: !!e.all_day }));
  const current = currentCourses();
  const courses = new Map(current.map((code) => [code, { code, items: [] as any[], files: [] as any[], bank: [] as any[], study: null as CourseStudy | null }]));
  const calendar = (db.query(`SELECT e.*, (d.id IS NOT NULL) AS done FROM events e LEFT JOIN done_items d ON d.id = e.id
     WHERE e.source IN ('google', 'apple') AND e.course IS NOT NULL ORDER BY e.start`).all() as any[])
    .map((e) => ({ ...e, done: !!e.done, all_day: !!e.all_day, kind: assignmentTitle(e.title) ? "assignment" : "event" }));
  for (const a of [...assignments, ...calendar]) courses.get(courseCode(a.course ?? "") ?? "")?.items.push(a);
  for (const f of db.query("SELECT * FROM drive_files WHERE course IS NOT NULL ORDER BY modified DESC").all() as any[]) courses.get(f.course)?.files.push(f);
  for (const b of db.query("SELECT * FROM bank_files ORDER BY folder, name").all() as any[]) courses.get(b.course)?.bank.push(b);
  for (const course of courses.values()) {
    course.items.sort((a, b) => toTime(a.start) - toTime(b.start));
    course.study = courseStudy(course.code);
  }
  return c.json([...courses.values()]);
});

app.get("/api/assignment/:id", (c) => {
  const assignment = assignmentById(c.req.param("id"));
  return assignment ? c.json(assignment) : c.json({ error: "Assignment is no longer in the dashboard." }, 404);
});
app.put("/api/courses/:code/study", async (c) => {
  const study = saveCourseStudy(c.req.param("code"), await c.req.json().catch(() => null));
  return study ? c.json(study) : c.json({ error: "Invalid course, notes, or study resource." }, 400);
});

app.get("/api/email/:id", (c) => {
  const row = db.query("SELECT * FROM emails WHERE id = ?").get(c.req.param("id")) as (MailLite & { tag: string }) | null;
  if (!row) return c.json({ error: "Message is no longer in the dashboard." }, 404);
  if (row.tag !== "jobs" && !classifyEmail(row)) return c.json({ ...row, application: null });
  const tracker = readTracker().apps;
  const queue = listQueue();
  const candidates = tracker.map(({ company, role, source, date, status, last_update }) => {
    const item = queue.find((entry) => entry.url === source);
    return { company, role, source, date, status, last_update, applicationId: item?.id ?? null };
  });
  const trackedUrls = new Set(tracker.map((app) => app.source));
  for (const item of queue) if (!trackedUrls.has(item.url)) {
    const date = item.updated_at.slice(0, 10);
    const app = { company: item.company, role: item.title, source: item.url, date, status: item.status, last_update: date, applicationId: item.id };
    candidates.push(app);
  }
  const match = matchRecruitingMessage(row, candidates);
  return c.json({
    ...row,
    application: match && { company: match.company, role: match.role, source: match.source, date: match.date, applicationId: match.applicationId },
  });
});

app.get("/api/email/:id/body", async (c) => {
  try { return c.json(await emailBody(c.req.param("id"), { full: c.req.query("full") === "1" })); }
  catch (e) { return c.json({ error: (e as Error).message }, 404); }
});

/** Save the Canvas calendar feed URL pasted on the Setup page (it carries a private token, so it never leaves this machine). */
app.post("/api/setup/canvas-feed", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  let url = String(body.url ?? "").trim().replace(/^webcal:\/\//i, "https://");
  let u: URL;
  try { u = new URL(url); } catch { return c.json({ ok: false, error: "That isn't a URL." }, 400); }
  if (u.protocol !== "https:" || !(/(^|\.)instructure\.com$/.test(u.hostname) || u.hostname === new URL(config.canvasBaseUrl).hostname) || !/^\/feeds\/calendars\/user_[A-Za-z0-9]+\.ics$/.test(u.pathname))
    return c.json({ ok: false, error: "Expected the Canvas Calendar Feed link, like https://school.instructure.com/feeds/calendars/user_….ics" }, 400);
  url = u.toString();
  setEnvValue("CANVAS_ICS_URL", url);
  (config as any).canvasIcsUrl = url;
  await jobs.canvas();
  const n = (db.query("SELECT COUNT(*) n FROM events WHERE source = 'canvas'").get() as any).n;
  return c.json({ ok: n > 0, items: n, error: n > 0 ? undefined : "Saved, but the feed returned no events. Check the link." });
});

app.route("/api/apply", applyRoutes);

app.get("/api/drive", (c) => {
  const current = new Set(currentCourses());
  const rows = db.query("SELECT * FROM drive_files ORDER BY modified DESC LIMIT 200").all() as any[];
  return c.json(rows.map((f) => ({ ...f, course: current.has(f.course) ? f.course : null })));
});

app.get("/api/documents", (c) => {
  try { return c.json({ dir: libraryDir(), docs: documents(c.req.query("refresh") === "1") }); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.get("/api/documents/pdf", (c) => {
  const file = libraryFile(c.req.query("path") ?? "");
  if (!file) return c.json({ error: "Not found" }, 404);
  return new Response(Bun.file(file), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${basename(file).replace(/"/g, "")}"` } });
});
app.post("/api/documents/reveal", async (c) => {
  const { path } = (await c.req.json().catch(() => ({}))) as { path?: string };
  const target = path === "library" ? libraryDir() : libraryFile(path ?? "");
  if (!target) return c.json({ error: "Not found" }, 404);
  Bun.spawn(["open", ...(path === "library" ? [] : ["-R"]), target]);
  return c.json({ ok: true });
});

app.get("/api/jobsearch", (c) => c.json(jobSearchStatus()));
app.post("/api/jobsearch", async (c) => {
  const request = await c.req.json().catch(() => null);
  const mode = request?.mode === "extended" ? "extended" : request?.mode === "rank" ? "rank" : "default";
  return c.json({ started: startJobSearch(mode), ...jobSearchStatus() });
});
app.get("/api/handshake/plan", (c) => c.json(handshakePlan()));
app.get("/api/handshake/status", (c) => c.json(handshakeSummary(join(config.jobSearchDir, "job_scraper"))));
app.post("/api/handshake/search", async (c) => {
  const capture = await c.req.json().catch(() => null);
  if (!capture || capture.signedIn === false) return c.json({ signedIn: false, found: 0, kept: 0, needDetails: [] });
  return c.json({ signedIn: true, ...ingestHandshakeSearch(join(config.jobSearchDir, "job_scraper"), parseHandshakeSearch(capture)) });
});
app.post("/api/handshake/details", async (c) => c.json(ingestHandshakeDetails(join(config.jobSearchDir, "job_scraper"), (await c.req.json().catch(() => ({}))).results ?? {})));
app.post("/api/jobsearch/cancel", (c) => c.json({ cancelled: cancelJobSearch(), ...jobSearchStatus() }));

app.put("/api/jobs/source", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.key !== "string") return c.json({ error: "Select a posting to edit." }, 400);
  try { return c.json(await editJobSource(body.key, body.url)); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});

app.get("/api/jobs/posting", async (c) => {
  const key = c.req.query("key");
  const url = c.req.query("url") ?? "";
  if (url.length > 4096) return c.json({ error: "Invalid posting URL." }, 400);
  const identity = postingIdentity(url);
  const listings = readRanked();
  const posting = listings.find((row) => key === row.key) ?? listings.find((row) => identity && identity === postingIdentity(row.url));
  const tracked = identity ? readTracker().apps.find((row) => postingIdentity(row.source) === identity) : undefined;
  const queued = identity ? listQueue().find((row) => postingIdentity(row.url) === identity) : undefined;
  const job = posting ?? queued ?? (tracked ? {
    url: tracked.source, company: tracked.company, title: tracked.role,
    description: tracked.description, pay: tracked.pay, location: tracked.location,
  } : null);
  if (!job) return c.json({ error: "This posting is not in the jobs feed or tracker." }, 404);
  return c.json(await resolvePosting(job, c.req.query("refresh") === "1"));
});

const LIST_DESCRIPTION_CHARS = 500;
// Fit explanations only change when the posting or the profile does.
const fitCache = new Map<string, ReturnType<typeof explainJobFit>>();
let fitCacheFor = "";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Everything that decides which postings can be listed: what is tracked or applied to, then freshness and eligibility. */
function jobPools() {
  const { apps, mtime } = readTracker();
  const queue = listQueue();
  const dismissed = dismissedJobs();
  const hiddenKeys = new Set([...queue, ...dismissed].map((item) => item.job_key));
  const trackedUrls = new Set([...apps.map((a) => a.source), ...queue.map((i) => i.url), ...dismissed.map((i) => i.url)].map(postingIdentity).filter(Boolean));
  const postings = readRanked();
  // A role already applied to (or being applied to) stays out of the list under any link, location or board copy.
  const alreadyApplied = roleMatcher([...appliedRoleRefs(), ...dismissedRoleRefs(postings), ...postings.filter((r) => r.status === "applied")]);
  const excluded = (r: RankedJob) => hiddenKeys.has(r.key) || [r.url, r.postingUrl, r.applyUrl].some((url) => url && trackedUrls.has(postingIdentity(url))) || alreadyApplied(r);
  const listable = postings.filter((r) => r.status === "ranked" || r.status === "new" || r.status === "needs_review" ||
    (r.status === "skipped" && (r.coding_screen || /leetcode.style screen|timed coding|coding assessment/i.test(r.skip_reason ?? ""))));
  const all = listable.filter((r) => !excluded(r));
  // Under $25/hr (or unpaid) is hidden unless the fit is strong enough to be worth it anyway.
  const fresh = freshJobs(all, { includeScreened: true }).filter((r) => !lowPayReason(payOf(r), r.rank_score));
  return { apps, mtime, queue, postings, excluded, all, fresh };
}

/** Hourly pay read from a posting's pay field or text, cached by posting and text size. */
const payCache = new Map<string, HourlyPay | null>();
function payOf(job: RankedJob): HourlyPay | null {
  const key = `${job.key}|${job.pay ?? ""}|${job.description?.length ?? 0}`;
  if (!payCache.has(key)) {
    if (payCache.size > 20_000) payCache.clear();
    payCache.set(key, postingPay(job));
  }
  return payCache.get(key)!;
}

/** Plain-language group for a reason a posting is not listed. */
function hiddenCategory(reason: string): string {
  if (/freshness window|open >/i.test(reason)) return "Open too long, no feed lists it";
  if (/lower fit|not on-type/i.test(reason)) return "An earlier search judged it a weaker fit";
  if (/ai-engineering scope|3rd\+|duplicate/i.test(reason)) return "An earlier search judged it out of scope";
  if (/leetcode|coding|timed/i.test(reason)) return "Coding screen";
  if (/citizen|clearance|veteran|military/i.test(reason)) return "Citizenship, clearance or veterans only";
  if (/ph\.?d|master|mba|advanced degree|graduate[- ]|graduate enrollment|graduate program|grad-degree/i.test(reason)) return "Graduate students only";
  if (/graduat|grad window|class of|rising senior|senior|junior|co-op|enrolled|attending/i.test(reason)) return "Graduation or co-op dates don't fit";
  if (/non-us|location|term-time|onsite|on-site/i.test(reason)) return "Location doesn't fit";
  if (/unpaid|pay\b|pays \$|under \$\d+\/hr|too low|volunteer/i.test(reason)) return "Pay under $25/hr";
  if (/pre-rank screen|not an internship|no ai|non-technical|out of scope|sales|off-profile/i.test(reason)) return "Off-profile role";
  if (/unfetchable|unavailable|no usable posting|no retrievable|term unconfirmed/i.test(reason)) return "Posting text unavailable";
  if (/closed|deadline|no longer|reviewed until/i.test(reason)) return "Closed or no longer listed";
  if (/eligibility|requirement/i.test(reason)) return "Failed an eligibility check";
  return reason ? "Other reason" : "No reason recorded";
}

function hiddenPostings(pools: ReturnType<typeof jobPools>) {
  const shown = new Set(pools.fresh.map((j) => j.key));
  const rows: Array<{ key: string; company: string; title: string; location: string | null; url: string; status: string; category: string; detail: string; rank_score: number | null; first_seen: string }> = [];
  for (const r of pools.postings) {
    // Postings older than the age limit are dropped for good, not listed as hidden.
    if (shown.has(r.key) || r.status === "applied" || pools.excluded(r) || ageDays(r) > MAX_POSTING_AGE_DAYS) continue;
    let detail: string;
    if (["stale", "skipped", "expired"].includes(r.status)) {
      detail = r.skip_reason ?? "";
      if (/already in the application tracker/i.test(detail)) continue;
    } else if (r.rank_ineligible) detail = r.rank_veto ?? "Does not meet a hard requirement";
    else if ((r.status === "ranked" || r.status === "new" || r.status === "needs_review") && lowPayReason(payOf(r), r.rank_score)) detail = lowPayReason(payOf(r), r.rank_score)!;
    else if (r.status === "ranked" || r.status === "new" || r.status === "needs_review") detail = "Outside the freshness window";
    else continue;
    rows.push({ key: r.key, company: r.company, title: r.title, location: r.location, url: r.url, status: r.status, category: hiddenCategory(detail), detail, rank_score: r.rank_score, first_seen: r.first_seen });
  }
  return rows;
}

app.get("/api/jobs/hidden", (c) => {
  const rows = hiddenPostings(jobPools());
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  const category = c.req.query("category") ?? "", q = (c.req.query("q") ?? "").toLowerCase();
  const matching = rows.filter((row) => (!category || row.category === category) && (!q || `${row.company} ${row.title}`.toLowerCase().includes(q)))
    .sort((a, b) => (b.rank_score ?? -1) - (a.rank_score ?? -1) || b.first_seen.localeCompare(a.first_seen));
  return c.json({ total: rows.length, groups: [...counts].map(([name, count]) => ({ category: name, count })).sort((a, b) => b.count - a.count), rows: matching.slice(0, 300), shown: Math.min(300, matching.length), matching: matching.length });
});

app.post("/api/jobs/restore", async (c) => {
  const body = await c.req.json().catch(() => null);
  try { restoreJob(String(body?.key ?? "")); return c.json({ ok: true }); }
  catch (error) { return c.json({ ok: false, error: (error as Error).message }, 409); }
});

/** The list is rebuilt only when a job file, the tracker, the queue or the day changes. */
let jobsCache: { key: string; body: string } | null = null;
function jobsCacheKey() {
  const stamp = (file: string) => { try { const info = statSync(file); return `${info.mtimeMs}:${info.size}`; } catch { return "none"; } };
  const dir = config.jobSearchDir;
  return [jobSourceRevision().revision, stamp(join(dir, "job_scraper", "seen_jobs.json")), stamp(join(dir, "job_search_tracker.csv")), stamp(join(dir, "job_scraper", "last_runs.json")),
    listQueue().map((item) => `${item.id}:${item.status}:${item.updated_at}`).join(","), dismissedJobs().length, new Date().toISOString().slice(0, 10)].join("|");
}

app.get("/api/jobs", (c) => {
  const cacheKey = jobsCacheKey();
  if (jobsCache?.key === cacheKey) return c.body(jobsCache.body, 200, { "content-type": "application/json; charset=UTF-8" });
  const pools = jobPools();
  const { apps, mtime, postings } = pools;
  const postingByUrl = new Map(postings.flatMap((r) => [r.url, r.postingUrl, r.applyUrl]
    .filter((url): url is string => !!url).map((url) => [postingIdentity(url), r] as const)));
  const postingByRole = new Map<string, RankedJob | null>();
  const roleKey = (company: string, title: string) => `${norm(company)}|${norm(title)}`;
  for (const posting of postings) {
    const key = roleKey(posting.company, posting.title);
    // Multiple postings can share a title but have different locations and pay.
    postingByRole.set(key, postingByRole.has(key) ? null : posting);
  }
  // One listing per posting: the same application link from several sources or locations becomes one row with every location.
  const uniqueRanked = dedupeListings(pools.fresh);
  const hidden = hiddenPostings(pools).length;
  let applicant: ReturnType<typeof loadApplicant>["applicant"] | null = null;
  try {
    const profile = loadApplicant();
    if (!profile.isExample) applicant = profile.applicant;
  } catch (error) { console.warn("[jobs] applicant profile unavailable:", (error as Error).message); }
  // "New" means the posting was added by the latest feed refresh or the latest AI search, nothing older.
  const applicantKey = JSON.stringify(applicant);
  if (applicantKey !== fitCacheFor) { fitCache.clear(); fitCacheFor = applicantKey; }
  const lastRuns = lastDiscoveryRuns();
  // What the user applied to versus removed nudges each score by up to ±10 (shown in Fit details).
  const prefs = currentPreferences(cacheKey);
  const ranked = uniqueRanked.map((job) => {
    const fitKey = `${job.key}|${job.description?.length ?? 0}|${job.location}|${job.rank_date}|${job.sourceEditedAt ?? ""}`;
    let cached = fitCache.get(fitKey);
    if (!cached) { cached = explainJobFit(job, applicant); fitCache.set(fitKey, cached); }
    const fit = structuredClone(cached); // the graduation block below may be rewritten for this response only
    const is_new = isFromLastRun(job, lastRuns);
    // The ranker vetoed this only for its graduation window; offer the alternative graduation dates that fit.
    if (job.grad_blocked && fit.graduation.state !== "conflict") {
      const { options, window } = fittingGradDates(job.grad_blocked);
      fit.graduation = { state: "conflict", profile: fit.graduation.profile, posting: window, alternatives: options,
        detail: `Ranker: ${job.grad_blocked}` };
    }
    // The list only needs enough text to search and preview; the Details view loads the full posting on demand.
    // Sending every saved description made this response about 7 MB.
    const description = job.description && job.description.length > LIST_DESCRIPTION_CHARS ? job.description.slice(0, LIST_DESCRIPTION_CHARS) : job.description;
    const pay = payOf(job);
    const nudge = job.rank_score == null ? { delta: 0, reasons: [] } : preferenceNudge(prefs, job);
    const score = job.rank_score == null ? null : Math.max(0, Math.min(100, Math.round(job.rank_score + nudge.delta)));
    const order = feedPriority(job) + nudge.delta;
    return { ...job, description, fit, is_new, rank_score: score, base_score: job.rank_score, learned: nudge.delta ? nudge : null,
      pay: job.pay ?? (pay?.source === "description" ? pay.text : null), pay_hourly: pay ? formatHourly(pay) : null, order };
  }).sort((a, b) => b.order - a.order || a.age - b.age).map(({ order: _order, ...job }) => job);
  const unranked = ranked.filter((job) => job.status === "new").length;
  const needsReview = ranked.filter((job) => job.status === "needs_review").length;
  const meta = readMeta();
  const payload = {
    apps: apps.map((a) => {
      const posting = postingByUrl.get(postingIdentity(a.source)) ?? postingByRole.get(roleKey(a.company, a.role));
      const manual = meta.get(metaKey(a));
      return {
        ...a, column: PIPELINE[a.status] ?? "Other",
        location: manual?.location || a.location || posting?.location || null,
        pay: manual?.pay || a.pay || posting?.pay || null,
        description: a.description || posting?.description || null,
        rank_note: posting?.rank_note ?? null,
      };
    }),
    ranked,
    unranked,
    needsReview,
    health: { listed: ranked.length, hidden, titleOnly: ranked.filter((job) => job.rank_method === "title").length },
    trackerUpdated: mtime,
  };
  const body = JSON.stringify(payload);
  jobsCache = { key: cacheKey, body };
  return c.body(body, 200, { "content-type": "application/json; charset=UTF-8" });
});

app.post("/api/done/:id", (c) => {
  const id = decodeURIComponent(c.req.param("id"));
  const exists = db.query("SELECT 1 FROM done_items WHERE id = ?").get(id);
  if (exists) db.query("DELETE FROM done_items WHERE id = ?").run(id);
  else db.query("INSERT INTO done_items (id) VALUES (?)").run(id);
  return c.json({ done: !exists });
});

app.post("/api/sync", async (c) => {
  const which = c.req.query("only");
  if (which && Object.hasOwn(jobs, which)) await jobs[which as keyof typeof jobs]();
  else await syncAll();
  return c.json({ ok: true });
});

app.get("/api/setup", async (c) => c.json(await runChecks()));

app.get("/api/google/connect", (c) => {
  try { return c.redirect(authUrl(c.req.query("hint"))); }
  catch (e) { return c.redirect(`/#/setup?error=${encodeURIComponent((e as Error).message)}`); }
});

app.get("/api/google/callback", async (c) => {
  const err = c.req.query("error");
  if (err) return c.redirect(`http://localhost:${config.port}/#/setup?error=${encodeURIComponent(err)}`);
  try {
    const email = await handleCallback(c.req.query("code") ?? "", c.req.query("state") ?? "");
    jobs.calendar(); jobs.gmail(); jobs.drive();
    return c.redirect(`http://localhost:${config.port}/#/setup?connected=${encodeURIComponent(email)}`);
  } catch (e) {
    return c.redirect(`http://localhost:${config.port}/#/setup?error=${encodeURIComponent((e as Error).message)}`);
  }
});

app.delete("/api/google/accounts/:email", (c) => {
  removeAccount(decodeURIComponent(c.req.param("email")));
  return c.json({ ok: true });
});

// Built UI. Served whenever dist/ exists, so a build made after the server started shows up without a restart.
app.use("/*", async (c, next) => {
  await next();
  if (!c.req.path.startsWith("/api/") && !c.res.headers.has("cache-control")) c.header("Cache-Control", "no-cache");
});
app.use("/*", serveStatic({ root: "./dist", rewriteRequestPath: (p) => p }));
app.get("*", async (c, next) => existsSync(join(config.distDir, "index.html")) ? serveStatic({ path: join("dist", "index.html") })(c, next) : c.text("Run `bun run build` to build the dashboard UI.", 503));

process.chdir(join(import.meta.dir, ".."));
try { ensureJobSearchWorkspace(); } catch (error) { console.warn("[workspace] could not prepare JOB_SEARCH_DIR:", (error as Error).message); }
startScheduler();

export default {
  port: config.port,
  hostname: "127.0.0.1",
  fetch: app.fetch,
  idleTimeout: 60,
};
console.log(`College Dashboard → http://localhost:${config.port}`);
