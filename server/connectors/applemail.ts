// Reads the school inbox from Apple Mail's local index (many schools block forwarding and IMAP,
// but Apple Mail can sync it as a Microsoft Exchange account).
// Requires Full Disk Access for the bun binary that runs the dashboard service.
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../config";
import { db, recordSync } from "../db";
import { keepImportantOnly, tagEmail, JOB_MAIL_DAYS } from "./google";

const MAIL_DIR = join(homedir(), "Library", "Mail");

export class MailAccessError extends Error {}

/** Newest V<n>/MailData/Envelope Index (V10 on Sonoma+, may bump on newer macOS). */
export function envelopeIndexPath(): string {
  let versions: string[];
  try {
    versions = readdirSync(MAIL_DIR).filter((d) => /^V\d+$/.test(d));
  } catch (e: any) {
    if (e.code === "EPERM" || e.code === "EACCES") {
      throw new MailAccessError("No permission to read Apple Mail data. Give the bun binary Full Disk Access (SETUP.md step 7).");
    }
    throw new MailAccessError("Apple Mail has no data on this Mac yet. Add your school account to Mail (SETUP.md step 7).");
  }
  versions.sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const v of versions) {
    const p = join(MAIL_DIR, v, "MailData", "Envelope Index");
    if (existsSync(p)) return p;
  }
  throw new MailAccessError("Apple Mail's index wasn't found. Open Mail once after adding your school account so it can download.");
}

function openIndex(): Database {
  const path = envelopeIndexPath();
  try {
    return new Database(path, { readonly: true });
  } catch (e: any) {
    if (/authoriz|permission|not permitted/i.test(e.message)) {
      throw new MailAccessError("No permission to read Apple Mail data. Give the bun binary Full Disk Access (SETUP.md step 7).");
    }
    throw e;
  }
}

const cols = (d: Database, table: string) =>
  new Set((d.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));

/** Finds the mailbox URL prefix (e.g. "ews://<uuid>/") of the account that receives mail for `email`. */
function accountPrefix(d: Database, email: string): string | null {
  const rows = d.query(
    `SELECT mb.url AS url FROM recipients r
       JOIN addresses a ON a.ROWID = r.address
       JOIN messages m ON m.ROWID = r.message
       JOIN mailboxes mb ON mb.ROWID = m.mailbox
     WHERE lower(a.address) = lower(?) ORDER BY m.date_received DESC LIMIT 200`,
  ).all(email) as { url: string }[];
  const counts = new Map<string, number>();
  for (const { url } of rows) {
    const m = url.match(/^[a-z]+:\/\/[^/]+\//i);
    if (m) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export type MailRow = {
  rowid: number; subject: string; from_addr: string; from_name: string | null; date: number;
  read: number; flagged: number; snippet: string | null; message_id: string | null; mailbox?: string;
};

export function readSchoolInbox(days = 14, limit = 150): { prefix: string; rows: MailRow[] } {
  if (!config.schoolEmail) throw new MailAccessError("Set SCHOOL_EMAIL in .env to read your school inbox from Apple Mail.");
  return readAppleInbox(config.schoolEmail, days, limit);
}

/** Inbox (last `days`) plus job mail from every other folder (Junk, Deleted, subfolders) for one Apple Mail account. */
export function readAppleInbox(email: string, days = 14, limit = 150): { prefix: string; rows: MailRow[] } {
  const d = openIndex();
  try {
    const m = cols(d, "messages");
    for (const need of ["sender", "subject", "date_received", "mailbox", "read"]) {
      if (!m.has(need)) throw new Error(`Unrecognized Apple Mail index format (messages.${need} missing)`);
    }
    const prefix = accountPrefix(d, email);
    if (!prefix) throw new MailAccessError(`Apple Mail has no messages for ${email}. Add the account in Mail and let it finish downloading.`);
    const hasSummary = m.has("summary") && cols(d, "summaries").size > 0;
    const hasGlobal = m.has("global_message_id") && cols(d, "message_global_data").has("message_id_header");
    const run = (mailboxClause: string, sinceDays: number, max: number) => d.query(
      `SELECT m.ROWID AS rowid, COALESCE(s.subject, '') AS subject, a.address AS from_addr, a.comment AS from_name,
              m.date_received AS date, m.read AS read, ${m.has("flagged") ? "m.flagged" : "0"} AS flagged,
              ${hasSummary ? "su.summary" : "NULL"} AS snippet,
              ${hasGlobal ? "g.message_id_header" : "NULL"} AS message_id, mb.url AS mailbox
         FROM messages m
         JOIN mailboxes mb ON mb.ROWID = m.mailbox
         LEFT JOIN subjects s ON s.ROWID = m.subject
         LEFT JOIN addresses a ON a.ROWID = m.sender
         ${hasSummary ? "LEFT JOIN summaries su ON su.ROWID = m.summary" : ""}
         ${hasGlobal ? "LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id" : ""}
        WHERE mb.url LIKE $prefix || '%' AND ${mailboxClause}
          AND m.date_received >= $since ${m.has("deleted") ? "AND m.deleted = 0" : ""}
        ORDER BY m.date_received DESC LIMIT $limit`,
    ).all({ $prefix: prefix, $since: Math.floor(Date.now() / 1000) - sinceDays * 86400, $limit: max }) as MailRow[];
    const rows = run("lower(mb.url) LIKE '%/inbox'", days, limit);
    // Job updates hide in Junk, Deleted Items and subfolders too: scan everything but sent/drafts, longer back, jobs only.
    const elsewhere = run(
      "lower(mb.url) NOT LIKE '%/inbox' AND lower(mb.url) NOT LIKE '%sent%' AND lower(mb.url) NOT LIKE '%draft%' AND lower(mb.url) NOT LIKE '%outbox%'",
      JOB_MAIL_DAYS, 400,
    ).filter((r) => tagEmail(r.from_name ? `${r.from_name} <${r.from_addr}>` : r.from_addr ?? "", "", r.subject ?? "", email) === "jobs");
    const recentJobs = run("lower(mb.url) LIKE '%/inbox'", JOB_MAIL_DAYS, 400)
      .filter((r) => r.date < Math.floor(Date.now() / 1000) - days * 86400)
      .filter((r) => tagEmail(r.from_name ? `${r.from_name} <${r.from_addr}>` : r.from_addr ?? "", "", r.subject ?? "", email) === "jobs");
    rows.push(...recentJobs, ...elsewhere);
    return { prefix, rows };
  } finally {
    d.close();
  }
}

export async function syncSchoolMail() {
  if (!config.schoolEmail) return;
  await syncAppleAccount(config.schoolEmail, "school", false);
}

/** Personal Outlook (LinkedIn Easy Apply and some portals reply there): screened like an important-only Gmail. */
/** Outlook has no Primary tab to lean on, so beyond school and job mail only people writing from personal or school addresses get through. */
const PERSONAL_SENDER = /@([\w-]+\.)*(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|proton|protonmail|aol)\.(com|me)>?$|\.edu>?$/i;

export function keepOutlook(tag: string, from: string, subject: string): boolean {
  if (tag === "school" || tag === "jobs") return true;
  return keepImportantOnly(tag, from, subject) && PERSONAL_SENDER.test(from.trim());
}

export async function syncOutlookMail() {
  if (!config.outlookEmail) return;
  await syncAppleAccount(config.outlookEmail, "outlook", true);
}

async function syncAppleAccount(email: string, inboxCategory: string, strict: boolean) {
  const src = `applemail:${email}`;
  try {
    const { rows } = readAppleInbox(email, strict ? 21 : 14, strict ? 250 : 150);
    const ins = db.query(
      `INSERT OR REPLACE INTO emails (id, account, thread_id, from_addr, to_addr, subject, snippet, date, unread, important, category, tag, url)
       VALUES ($id, $account, NULL, $from, $to, $subject, $snippet, $date, $unread, $important, $category, $tag, $url)`,
    );
    let kept = 0;
    db.transaction(() => {
      db.query("DELETE FROM emails WHERE account = ?").run(email);
      for (const r of rows) {
        const from = r.from_name ? `${r.from_name} <${r.from_addr}>` : r.from_addr ?? "";
        const tag = tagEmail(from, "", r.subject ?? "", email);
        if (strict && !keepOutlook(tag, from, r.subject ?? "")) continue;
        const mid = r.message_id?.replace(/^<|>$/g, "");
        ins.run({
          $id: `${email}:${r.rowid}`, $account: email, $from: from, $to: email,
          $subject: r.subject || "(no subject)", $snippet: (r.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 240),
          $date: new Date(r.date * 1000).toISOString(), $unread: r.read ? 0 : 1, $important: r.flagged ? 1 : 0,
          $category: /junk|spam/i.test(r.mailbox ?? "") ? "spam" : /delet|trash/i.test(r.mailbox ?? "") ? "trash" : inboxCategory,
          $tag: tag,
          // message:// opens the exact message in Apple Mail; otherwise fall back to Outlook on the web.
          $url: mid ? `message://${encodeURIComponent(`<${mid}>`)}` : strict ? "https://outlook.live.com/mail/" : "https://outlook.office.com/mail/",
        });
        kept++;
      }
    })();
    recordSync(src, true, kept);
  } catch (e) {
    if (e instanceof MailAccessError && !db.query("SELECT last_ok FROM sync_status WHERE source = ? AND last_ok IS NOT NULL").get(src)) {
      return; // not set up yet: Setup shows it as a to-do instead of a failing source
    }
    recordSync(src, false, 0, (e as Error).message);
  }
}
