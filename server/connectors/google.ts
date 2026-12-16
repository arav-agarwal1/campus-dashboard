import { existsSync, readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { config, redirectUri } from "../config";
import { db, recordSync } from "../db";
import { courseCode, currentCourses } from "../courses";

// Read-only scopes. The dashboard can never send, delete or edit anything in Google.
export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
];

type ClientCreds = { client_id: string; client_secret: string };

export function loadClient(): ClientCreds | null {
  if (!existsSync(config.googleClientFile)) return null;
  const raw = JSON.parse(readFileSync(config.googleClientFile, "utf8"));
  const c = raw.installed ?? raw.web;
  if (!c?.client_id || !c?.client_secret) throw new Error("google-oauth-client.json is missing client_id/client_secret");
  return { client_id: c.client_id, client_secret: c.client_secret };
}

export function clientKind(): "installed" | "web" | null {
  if (!existsSync(config.googleClientFile)) return null;
  const raw = JSON.parse(readFileSync(config.googleClientFile, "utf8"));
  return raw.installed ? "installed" : raw.web ? "web" : null;
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function authUrl(loginHint?: string): string {
  const client = loadClient();
  if (!client) throw new Error("Save the Google OAuth client JSON to secrets/google-oauth-client.json first");
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  db.query("DELETE FROM oauth_state WHERE created < ?").run(Date.now() - 15 * 60_000);
  db.query("INSERT INTO oauth_state (state, verifier, created) VALUES (?, ?, ?)").run(state, verifier, Date.now());
  const p = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  });
  if (loginHint) p.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export async function handleCallback(code: string, state: string): Promise<string> {
  const row = db.query("SELECT verifier FROM oauth_state WHERE state = ?").get(state) as { verifier: string } | null;
  if (!row) throw new Error("Sign-in link expired. Start again from Setup.");
  db.query("DELETE FROM oauth_state WHERE state = ?").run(state);
  const client = loadClient()!;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: client.client_id, client_secret: client.client_secret,
      redirect_uri: redirectUri(), grant_type: "authorization_code", code_verifier: row.verifier,
    }),
  });
  const tok = await res.json() as any;
  if (!res.ok) throw new Error(`Google token exchange failed: ${tok.error_description ?? tok.error}`);
  if (!tok.refresh_token) throw new Error("Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.");
  const info = await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${tok.access_token}` },
  })).json() as any;
  const email = info.email as string;
  db.query(
    `INSERT INTO google_accounts (email, refresh_token, access_token, expires_at, scopes)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET refresh_token = excluded.refresh_token,
       access_token = excluded.access_token, expires_at = excluded.expires_at, scopes = excluded.scopes,
       added_at = datetime('now')`,
  ).run(email, tok.refresh_token, tok.access_token, Date.now() + tok.expires_in * 1000, tok.scope);
  return email;
}

export type Account = { email: string; scopes: string; added_at: string };
export const accounts = () => db.query("SELECT email, scopes, added_at FROM google_accounts ORDER BY added_at").all() as Account[];

/** While the Google app is in "Testing", refresh tokens die 7 days after consent. */
export function accountInfo() {
  return accounts().map((a) => {
    const consented = new Date(a.added_at.replace(" ", "T") + "Z");
    const expires = config.googleTestingMode ? new Date(consented.getTime() + 7 * 86400_000).toISOString() : null;
    const err = (db.query("SELECT last_error FROM sync_status WHERE source LIKE ? AND last_error IS NOT NULL").get(`%:${a.email}`) as any)?.last_error as string | undefined;
    return { email: a.email, connectedAt: consented.toISOString(), expires, needsReconnect: !!err && /expired|revoked|invalid_grant/i.test(err) };
  });
}

export function removeAccount(email: string) {
  db.query("DELETE FROM google_accounts WHERE email = ?").run(email);
  db.query("DELETE FROM events WHERE source = 'google' AND account = ?").run(email);
  db.query("DELETE FROM emails WHERE account = ?").run(email);
  db.query("DELETE FROM drive_files WHERE account = ?").run(email);
}

export async function accessToken(email: string): Promise<string> {
  const row = db.query("SELECT * FROM google_accounts WHERE email = ?").get(email) as any;
  if (!row) throw new Error(`${email} is not connected`);
  if (row.access_token && row.expires_at > Date.now() + 60_000) return row.access_token;
  const client = loadClient();
  if (!client) throw new Error("Google OAuth client file missing");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.client_id, client_secret: client.client_secret,
      refresh_token: row.refresh_token, grant_type: "refresh_token",
    }),
  });
  const tok = await res.json() as any;
  if (!res.ok) {
    throw new Error(tok.error === "invalid_grant"
      ? `Sign-in for ${email} expired or was revoked. Reconnect it in Setup (and make sure the Google app is published "In production").`
      : `Token refresh failed for ${email}: ${tok.error_description ?? tok.error}`);
  }
  db.query("UPDATE google_accounts SET access_token = ?, expires_at = ? WHERE email = ?")
    .run(tok.access_token, Date.now() + tok.expires_in * 1000, email);
  return tok.access_token;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True for Google's "slow down" answers: 429, or 403 with a rate-limit or per-minute quota reason. */
export function isRateLimited(status: number, body: any): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  const reasons = (body?.error?.errors ?? []).map((e: any) => e?.reason).join(" ");
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(reasons) || /quota exceeded.*per minute|rate limit/i.test(body?.error?.message ?? "");
}

export async function gapi(email: string, url: string, attempt = 0): Promise<any> {
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${await accessToken(email)}` },
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => ({})) as any;
  if (!res.ok) {
    // Per-minute limits clear within a minute: wait and retry (about 2, 4, 8, 16, 32 seconds) before giving up.
    if (isRateLimited(res.status, body) && attempt < 5) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(after > 0 ? after * 1000 : 2000 * 2 ** attempt + Math.random() * 500);
      return gapi(email, url, attempt + 1);
    }
    const msg = body?.error?.message ?? res.statusText;
    if (/has not been used|is disabled/i.test(msg)) throw new Error(`An API is not enabled in your Google Cloud project: ${msg}`);
    throw new Error(`${res.status} ${msg}`);
  }
  return body;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// ---------- Calendar ----------
export async function syncCalendar(email: string) {
  const src = `calendar:${email}`;
  try {
    const list = await gapi(email, "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader");
    const cals = (list.items ?? []).filter((c: any) => c.selected !== false && !String(c.id).includes("#holiday"));
    const timeMin = new Date(Date.now() - 2 * 86400_000).toISOString();
    const timeMax = new Date(Date.now() + 30 * 86400_000).toISOString();
    const rows: any[] = [];
    for (const cal of cals) {
      const q = new URLSearchParams({ timeMin, timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "250" });
      const data = await gapi(email, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
      for (const ev of data.items ?? []) {
        if (ev.status === "cancelled") continue;
        const allDay = !!ev.start?.date;
        rows.push({
          $id: `google:${email}:${cal.id}:${ev.id}`, $account: email, $calendar: cal.summaryOverride ?? cal.summary,
          $title: ev.summary ?? "(no title)", $start: ev.start?.dateTime ?? ev.start?.date,
          $end: ev.end?.dateTime ?? ev.end?.date ?? null, $allDay: allDay ? 1 : 0,
          $location: ev.location ?? null, $url: ev.htmlLink ?? null, $course: courseCode(ev.summary ?? ""),
        });
      }
    }
    const ins = db.query(
      `INSERT OR REPLACE INTO events (id, source, account, calendar, title, start, end, all_day, location, url, course, kind)
       VALUES ($id, 'google', $account, $calendar, $title, $start, $end, $allDay, $location, $url, $course, 'event')`,
    );
    db.transaction(() => {
      db.query("DELETE FROM events WHERE source = 'google' AND account = ?").run(email);
      for (const r of rows) ins.run(r);
    })();
    recordSync(src, true, rows.length);
  } catch (e) {
    recordSync(src, false, 0, (e as Error).message);
  }
}

// ---------- Gmail ----------
const TAG_RULES: [string, RegExp][] = [
  ["news", /daily ?digest|newsletter|this week on|\[[^\]]*news[^\]]*\]/i],
  ["school", /\.edu\b|instructure|canvas|piazza|gradescope|registrar/i],
  ["jobs", /greenhouse|lever\.co|ashbyhq|myworkday|workday|linkedin.*job|handshake|smartrecruiters|icims|jobvite|taleo|\binterview\b|your application|application (received|status|update)|thank you for applying|offer letter|recruit/i],
  ...config.emailTags,
  ["news", /nytimes|substack|newsletter|digest|morning brew|axios|bloomberg|wsj\.com|noreply@medium/i],
  ["social", /instagram|facebookmail|linkedin\.com|twitter|x\.com|tiktok|snapchat|discord/i],
];

export function tagEmail(from: string, to: string, subject: string, account: string): string {
  const hay = `${from} ${subject}`; // not `to`: mail to the school address would all look like "school"
  for (const [tag, re] of TAG_RULES) if (re.test(hay)) return tag;
  return "other";
}

/** Automated mail: orders, receipts, shipping, sign-ups, security notices, app notifications. */
const APP_NOISE = /\b(no[-_]?reply|do[-_]?not[-_]?reply|notifications?|mailer|alerts?|updates|info|news|hello|hi|hey|team|support|orders?|receipts?|shipping|accounts?|marketing|promo|events?)[\w.+-]*@|you shared .* data with|swag|order (details|confirm|update|#)|your (order|receipt|delivery|package|trip|ride)|has shipped|out for delivery|delivered|receipt|invoice|verification code|verify your|confirm your (email|account)|welcome to|security alert|sign-?in|new login|password|policy|terms of service|subscription|% off|sale\b/i;

/** Personal-inbox rule: keep only mail a person wrote, or anything about school or jobs. */
export function keepImportantOnly(tag: string, from: string, subject: string): boolean {
  if (tag === "school" || tag === "jobs") return true;
  if (tag === "news" || tag === "social") return false;
  return !APP_NOISE.test(`${from} ${subject}`);
}

/** Excluded in the search itself so bulk senders cannot crowd real mail out of the fetch window. */
const NOISE_SENDERS = "-from:(nytimes.com OR instagram.com OR facebookmail.com OR discord.com OR linkedin.com OR x.com OR twitter.com OR tiktok.com OR substack.com OR medium.com)";

/** How far back job mail is scanned (all folders, spam and trash included) so status updates catch older replies. */
export const JOB_MAIL_DAYS = 60;

const JOB_WORDS = "(interview OR offer OR recruiter OR recruiting OR application OR internship OR greenhouse OR workday OR lever OR ashby OR handshake)";

/** Message details are downloaded once; read state is refreshed from a cheap list call, and everything again every 6 hours. */
const FULL_REFRESH_MS = 6 * 3_600_000;
const lastFull = new Map<string, number>();

export async function syncGmail(email: string) {
  const src = `gmail:${email}`;
  const strict = config.importantOnly.includes(email.toLowerCase());
  try {
    const queries = strict
      ? [`in:inbox newer_than:21d category:primary ${NOISE_SENDERS}`, `in:inbox newer_than:21d category:updates ${JOB_WORDS} ${NOISE_SENDERS}`]
      : ["in:inbox newer_than:14d -category:promotions -category:social"];
    // Job updates land in spam, trash, archive and other tabs too: one extra pass over everything, jobs only.
    const jobQuery = `in:anywhere newer_than:${JOB_MAIL_DAYS}d ${JOB_WORDS}`;
    const lists = await Promise.all([...queries, jobQuery].map((q) =>
      gapi(email, `https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ q, maxResults: q === jobQuery ? "150" : "75", includeSpamTrash: String(q === jobQuery) })}`)));
    const jobOnly = new Set<string>((lists.at(-1)?.messages ?? []).map((m: any) => m.id as string));
    for (const l of lists.slice(0, -1)) for (const m of l.messages ?? []) jobOnly.delete(m.id);
    const ids: string[] = [...new Set(lists.flatMap((l) => (l.messages ?? []).map((m: any) => m.id as string)))];

    // Only download details for messages not seen before (the quota is charged per message).
    const full = Date.now() - (lastFull.get(email) ?? 0) > FULL_REFRESH_MS;
    const known = new Map<string, any>();
    const skippedBefore = new Set<string>();
    if (!full) {
      for (const row of db.query("SELECT * FROM emails WHERE account = ?").all(email) as any[]) known.set(row.id.slice(email.length + 1), row);
      for (const row of db.query("SELECT id FROM gmail_skipped WHERE id LIKE ?").all(`${email}:%`) as { id: string }[]) skippedBefore.add(row.id.slice(email.length + 1));
    }
    const fresh = ids.filter((id) => !known.has(id) && !skippedBefore.has(id));
    const unread = new Set<string>();
    if (!full && known.size) {
      const u = await gapi(email, `https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ q: `is:unread newer_than:${JOB_MAIL_DAYS}d`, maxResults: "500", includeSpamTrash: "true" })}`);
      for (const m of u.messages ?? []) unread.add(m.id);
    }
    const msgs = await pool(fresh, 3, (id) =>
      gapi(email, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Delivered-To`),
    );
    const ins = db.query(
      `INSERT OR REPLACE INTO emails (id, account, thread_id, from_addr, to_addr, subject, snippet, date, unread, important, category, tag, url)
       VALUES ($id, $account, $thread, $from, $to, $subject, $snippet, $date, $unread, $important, $category, $tag, $url)`,
    );
    let skipped = 0;
    const skip = db.query("INSERT OR IGNORE INTO gmail_skipped (id) VALUES (?)");
    const keepIds = new Set(ids);
    db.transaction(() => {
      db.query("DELETE FROM emails WHERE account = ?").run(email);
      if (full) db.query("DELETE FROM gmail_skipped WHERE id LIKE ?").run(`${email}:%`);
      else db.query("DELETE FROM gmail_skipped WHERE id LIKE ? AND at < datetime('now', '-90 days')").run(`${email}:%`);
      for (const [id, row] of known) {
        if (!keepIds.has(id)) continue; // no longer in any query (archived, older, deleted)
        ins.run({
          $id: row.id, $account: email, $thread: row.thread_id, $from: row.from_addr, $to: row.to_addr, $subject: row.subject,
          $snippet: row.snippet, $date: row.date, $unread: unread.has(id) ? 1 : 0, $important: row.important,
          $category: row.category, $tag: row.tag, $url: row.url,
        });
      }
      for (const m of msgs) {
        const h = Object.fromEntries((m.payload?.headers ?? []).map((x: any) => [x.name.toLowerCase(), x.value]));
        const labels: string[] = m.labelIds ?? [];
        const to = [h["to"], h["delivered-to"]].filter(Boolean).join(", ");
        const tag = tagEmail(h["from"] ?? "", to, h["subject"] ?? "", email);
        if ((jobOnly.has(m.id) && tag !== "jobs") // the wide pass keeps only job mail
          || (strict && !keepImportantOnly(tag, h["from"] ?? "", h["subject"] ?? ""))) { skipped++; skip.run(`${email}:${m.id}`); continue; }
        ins.run({
          $id: `${email}:${m.id}`, $account: email, $thread: m.threadId, $from: h["from"] ?? "", $to: to,
          $subject: h["subject"] ?? "(no subject)", $snippet: decodeEntities(m.snippet ?? ""),
          $date: new Date(Number(m.internalDate)).toISOString(), $unread: labels.includes("UNREAD") ? 1 : 0,
          $important: labels.includes("IMPORTANT") ? 1 : 0,
          $category: labels.includes("SPAM") ? "spam" : labels.includes("TRASH") ? "trash"
            : (labels.find((l) => l.startsWith("CATEGORY_")) ?? "").replace("CATEGORY_", "").toLowerCase(),
          $tag: tag,
          $url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${m.threadId}`,
        });
      }
    })();
    if (full) lastFull.set(email, Date.now());
    recordSync(src, true, (db.query("SELECT COUNT(*) n FROM emails WHERE account = ?").get(email) as { n: number }).n);
  } catch (e) {
    recordSync(src, false, 0, (e as Error).message);
  }
}

function decodeEntities(s: string) {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** Count recent mail addressed to the school account, to confirm forwarding works. */
export async function schoolForwardingCount(email: string, schoolEmail: string): Promise<number> {
  const q = new URLSearchParams({ q: `(to:${schoolEmail} OR deliveredto:${schoolEmail} OR from:instructure.com OR from:${new URL(config.canvasBaseUrl).hostname}) newer_than:7d`, maxResults: "10" });
  const data = await gapi(email, `https://gmail.googleapis.com/gmail/v1/users/me/messages?${q}`);
  return data.resultSizeEstimate ?? (data.messages?.length ?? 0);
}

// ---------- Drive ----------
export const courseFromName = courseCode;

type DriveItem = { id: string; name: string; mimeType: string; webViewLink?: string };
const FOLDER = "application/vnd.google-apps.folder";

async function driveList(email: string, q: string, pageSize = 200): Promise<DriveItem[]> {
  const params = new URLSearchParams({ q: `${q} and trashed = false`, pageSize: String(pageSize), fields: "files(id,name,mimeType,webViewLink)",
    includeItemsFromAllDrives: "true", supportsAllDrives: "true", orderBy: "name" });
  return (await gapi(email, `https://www.googleapis.com/drive/v3/files?${params}`)).files ?? [];
}

/** Past material for current courses from the shared study bank (Academics/<SUBJECT>/<number...>). Never creates courses. */
export async function syncStudyBank(email: string) {
  if (!config.studyBankFolder) return 0;
  const courses = currentCourses();
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const roots = await driveList(email, `mimeType = '${FOLDER}' and name = '${esc(config.studyBankFolder)}'`, 5);
  if (!roots.length) return 0;
  const academics = (await driveList(email, `'${roots[0].id}' in parents and mimeType = '${FOLDER}' and name = 'Academics'`, 5))[0];
  if (!academics) return 0;
  const subjects = await driveList(email, `'${academics.id}' in parents and mimeType = '${FOLDER}'`);
  const rows: any[] = [];
  for (const course of courses) {
    const [subj, num] = course.split(" ");
    const s = subjects.find((x) => x.name.trim().toUpperCase() === subj);
    if (!s) continue;
    const folders = (await driveList(email, `'${s.id}' in parents and mimeType = '${FOLDER}'`))
      .filter((f) => new RegExp(`^${num}(?!\\d)`).test(f.name.trim()));
    for (const f of folders) {
      for (const item of await driveList(email, `'${f.id}' in parents`, 100)) {
        rows.push({ $id: `${f.id}:${item.id}`, $course: course, $name: item.name, $mime: item.mimeType,
          $url: item.webViewLink ?? `https://drive.google.com/drive/folders/${item.id}`, $folder: `${subj}/${f.name}`,
          $folderUrl: f.webViewLink ?? `https://drive.google.com/drive/folders/${f.id}` });
      }
    }
  }
  const ins = db.query(`INSERT OR REPLACE INTO bank_files (id, course, name, mime, url, folder, folder_url)
    VALUES ($id, $course, $name, $mime, $url, $folder, $folderUrl)`);
  db.transaction(() => { db.query("DELETE FROM bank_files").run(); for (const r of rows) ins.run(r); })();
  return rows.length;
}

export async function syncDrive(email: string) {
  const src = `drive:${email}`;
  try {
    const q = new URLSearchParams({
      q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
      orderBy: "modifiedTime desc",
      pageSize: "100",
      fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      includeItemsFromAllDrives: "true",
      supportsAllDrives: "true",
    });
    const data = await gapi(email, `https://www.googleapis.com/drive/v3/files?${q}`);
    const ins = db.query(
      `INSERT OR REPLACE INTO drive_files (id, account, name, mime, modified, url, course)
       VALUES ($id, $account, $name, $mime, $modified, $url, $course)`,
    );
    db.transaction(() => {
      db.query("DELETE FROM drive_files WHERE account = ?").run(email);
      for (const f of data.files ?? []) {
        ins.run({
          $id: `${email}:${f.id}`, $account: email, $name: f.name, $mime: f.mimeType,
          $modified: f.modifiedTime, $url: f.webViewLink, $course: courseFromName(f.name),
        });
      }
    })();
    let bank = 0;
    try { bank = await syncStudyBank(email); } catch (e) { console.error("study bank:", (e as Error).message); }
    recordSync(src, true, (data.files?.length ?? 0) + bank);
  } catch (e) {
    recordSync(src, false, 0, (e as Error).message);
  }
}
