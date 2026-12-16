// Full message bodies on demand (for "Draft reply"): Gmail via the API, school mail via Apple Mail's .emlx files.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config";
import { db } from "../db";
import { envelopeIndexPath, readAppleInbox } from "./applemail";
import { gapi } from "./google";

const MAX = 12_000;

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", copy: "©", reg: "®", trade: "™", middot: "·", zwnj: "", zwj: "", shy: "" };
function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    try {
      if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    } catch { return ""; }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string) {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*?href=["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => `${label} (${href.replace(/&amp;/g, "&")})`) // keep links (verification emails)
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table|blockquote)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t\u00a0]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Sanitized, self-contained HTML document for a sandboxed iframe (no scripts, links open in a new window, no remote code). */
export function sanitizeHtml(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|iframe|object|embed|applet|frameset|frame|noscript|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|iframe|object|embed|applet|frame|base|meta|link|form|input|button|select|textarea)\b[^>]*>/gi, "")
    .replace(/<\/?(html|head|body|form)\b[^>]*>/gi, "")
    .replace(/\s(on\w+|formaction|srcdoc)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(href|src|xlink:href|action)\s*=\s*("\s*(?:javascript|vbscript|data:text)[^"]*"|'\s*(?:javascript|vbscript|data:text)[^']*')/gi, ' $1="#"')
    .replace(/<a\b/gi, '<a target="_blank" rel="noopener noreferrer"');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; font-src https: data:"><base target="_blank"><style>body{margin:12px;font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1f2328;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}</style></head><body>${body}</body></html>`;
}

/** Drop quoted history ("On ... wrote:" and "> " lines) so drafts focus on the latest message. */
function stripQuoted(text: string) {
  const cut = text.search(/\n(On .{5,200} wrote:|From: .+\nSent: |-----Original Message-----)/);
  return (cut > 0 ? text.slice(0, cut) : text).split("\n").filter((l) => !l.startsWith(">")).join("\n").trim();
}

// ---------- minimal MIME ----------
type Part = { headers: Record<string, string>; body: string };

function splitPart(raw: string): Part {
  const m = raw.match(/\r?\n\r?\n/);
  const head = m ? raw.slice(0, m.index) : /^[\w-]+:/.test(raw) ? raw : "";
  const body = m ? raw.slice(m.index! + m[0].length) : /^[\w-]+:/.test(raw) ? "" : raw;
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { headers, body };
}

/** "text/html; charset=utf-8; name=x" -> { type, params } (quoted or bare parameter values). */
function parseCT(v: string | undefined): { type: string; params: Record<string, string> } {
  const value = v ?? "";
  const type = (value.split(";")[0] ?? "").trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const m of value.matchAll(/;\s*([\w*.-]+)\s*=\s*(?:"([^"]*)"|([^;\s]*))/g)) params[m[1].toLowerCase()] = (m[2] ?? m[3] ?? "").trim();
  return { type, params };
}

function qpBytes(body: string): Buffer {
  const qp = body.replace(/[ \t]+(\r?\n)/g, "$1").replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < qp.length; i++) {
    const c = qp.charCodeAt(i);
    if (c === 61 && /^[0-9A-Fa-f]{2}$/.test(qp.slice(i + 1, i + 3))) { out.push(parseInt(qp.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(c & 0xff);
  }
  return Buffer.from(out);
}

// Bun's TextDecoder lacks many legacy labels (iso-8859-2/15, windows-125x, koi8-r), so cover the common ones by hand.
const L2 = "\u00A0Ą˘Ł¤ĽŚ§¨ŠŞŤŹ\u00ADŽŻ°ą˛ł´ľśˇ¸šşťź˝žżŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙";
const L15: Record<number, string> = { 0xa4: "€", 0xa6: "Š", 0xa8: "š", 0xb4: "Ž", 0xb8: "ž", 0xbc: "Œ", 0xbd: "œ", 0xbe: "Ÿ" };

function decodeBytes(bytes: Buffer, charset: string): string {
  const cs = charset.toLowerCase().replace(/^"|"$/g, "").trim() || "utf-8";
  if (/^(iso[-_]?8859[-_]?2|latin2|windows-1250|cp1250)$/.test(cs) && L2.length === 96) {
    return Array.from(bytes, (b) => (b < 0xa0 ? String.fromCharCode(b) : L2[b - 0xa0])).join("");
  }
  if (/^(iso[-_]?8859[-_]?15|latin9)$/.test(cs)) return Array.from(bytes, (b) => L15[b] ?? String.fromCharCode(b)).join("");
  const label = cs === "utf8" ? "utf-8" : cs === "us-ascii" || cs === "ascii" || /^iso[-_]?8859/.test(cs) || /^(windows|cp)-?125\d$/.test(cs) ? "windows-1252" : cs;
  for (const l of [label, "utf-8"]) {
    try { return new TextDecoder(l).decode(bytes); } catch { /* unknown charset label: try the next */ }
  }
  return bytes.toString("latin1");
}

function decode(part: Part): string {
  const enc = (part.headers["content-transfer-encoding"] ?? "").trim().toLowerCase();
  const charset = parseCT(part.headers["content-type"]).params.charset ?? "utf-8";
  let bytes: Buffer;
  if (enc === "base64") bytes = Buffer.from(part.body.replace(/[^A-Za-z0-9+/=_-]/g, ""), "base64");
  else if (enc === "quoted-printable") bytes = qpBytes(part.body);
  else bytes = Buffer.from(part.body, "latin1");
  let text = decodeBytes(bytes, charset);
  // Raw 8-bit bodies that were really utf-8 but labelled otherwise: if it looks like mojibake, retry as utf-8.
  if (/[\u00c2\u00c3\u00e2][\u0080-\u00bf\u20ac\u201a-\u203a]/.test(text) && charset.toLowerCase() !== "utf-8") {
    try { const u = new TextDecoder("utf-8", { fatal: true }).decode(bytes); text = u; } catch { /* keep */ }
  }
  return text.replace(/^\ufeff/, "");
}

function splitMultipart(body: string, boundary: string): string[] {
  const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\r?\\n)--${esc}(--)?[ \\t]*(?=\\r?\\n|$)`, "g");
  const marks = [...body.matchAll(re)];
  const parts: string[] = [];
  for (let i = 0; i < marks.length; i++) {
    const from = marks[i].index! + marks[i][0].length;
    if (marks[i][1]) break;
    const to = i + 1 < marks.length ? marks[i + 1].index! : body.length;
    parts.push(body.slice(from, to).replace(/^\r?\n/, ""));
  }
  return parts;
}

type Found = { plain?: string; html?: string };

const looksLikeHtml = (t: string) => /<(html|body|div|table|p|br|span|a|img|center|td)\b[^>]*>/i.test(t) && (t.match(/<\/?[a-z][^>]*>/gi)?.length ?? 0) >= 3;

function findText(part: Part, depth = 0): Found {
  const { type: ct, params } = parseCT(part.headers["content-type"] ?? "text/plain");
  const disp = part.headers["content-disposition"] ?? "";
  if (/^attachment/i.test(disp) && (!ct.startsWith("text/") || /filename/i.test(disp))) return {};
  if (ct.startsWith("multipart/") && depth < 10) {
    const boundary = params.boundary;
    if (!boundary) return {};
    const out: Found = {};
    for (const chunk of splitMultipart(part.body, boundary)) {
      const r = findText(splitPart(chunk), depth + 1);
      out.plain ??= r.plain; out.html ??= r.html;
    }
    return out;
  }
  if (ct === "message/rfc822" && depth < 10) return findText(splitPart(decode(part) || part.body), depth + 1);
  if (ct === "text/plain" || (ct === "" && !part.headers["content-type"])) {
    const t = decode(part);
    return looksLikeHtml(t) ? { html: t } : { plain: t };
  }
  if (ct === "text/html" || ct === "application/xhtml+xml") return { html: decode(part) };
  return {};
}

export type ParsedMessage = { text: string; html?: string };

/** Readable text plus (when the source had HTML) the raw HTML. */
export function parseMessage(raw: string): ParsedMessage {
  const t = findText(splitPart(raw));
  const text = (t.plain && t.plain.trim() ? t.plain : t.html ? htmlToText(t.html) : "").replace(/\r\n?/g, "\n");
  return { text, html: t.html && t.html.trim() ? t.html : undefined };
}

export function parseRfc822(raw: string): string {
  return parseMessage(raw).text;
}

// ---------- School / Outlook (Apple Mail) ----------
type EmlxIndex = { at: number; files: Map<number, { path: string; partial: boolean }> };
const emlxCache = new Map<string, EmlxIndex>();
const TTL = 10 * 60_000, MISS_REBUILD = 30_000;

function buildIndex(dir: string): EmlxIndex {
  const files = new Map<number, { path: string; partial: boolean }>();
  let entries: any[] = [];
  try { entries = readdirSync(dir, { recursive: true, withFileTypes: true }) as any[]; } catch { /* unreadable: empty index */ }
  for (const e of entries) {
    const m = e.isFile() && /^(\d+)(\.partial)?\.emlx$/.exec(e.name);
    if (!m) continue;
    const rowid = Number(m[1]), partial = !!m[2];
    const prev = files.get(rowid);
    if (!prev || (prev.partial && !partial)) files.set(rowid, { path: join(e.parentPath ?? e.path, e.name), partial });
  }
  return { at: Date.now(), files };
}

function findEmlx(dir: string, rowid: number) {
  let idx = emlxCache.get(dir);
  if (!idx || Date.now() - idx.at > TTL) emlxCache.set(dir, (idx = buildIndex(dir)));
  let hit = idx.files.get(rowid);
  if (!hit && Date.now() - idx.at > MISS_REBUILD) { emlxCache.set(dir, (idx = buildIndex(dir))); hit = idx.files.get(rowid); }
  return hit ?? null;
}

class NoBody extends Error {}

function appleBody(email: string, rowid: number): ParsedMessage & { partial: boolean } {
  let file: { path: string; partial: boolean } | null;
  try {
    const { prefix } = readAppleInbox(email, 1, 1);
    const accountId = prefix.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");
    file = findEmlx(join(envelopeIndexPath(), "..", "..", accountId), rowid);
  } catch (e) { throw new NoBody((e as Error).message); }
  if (!file) throw new NoBody("Apple Mail hasn't downloaded this message's body yet. Open it in Mail once, then try again.");
  const buf = readFileSync(file.path);
  const nl = buf.indexOf(10);
  const len = parseInt(buf.subarray(0, nl).toString(), 10);
  const raw = buf.subarray(nl + 1, nl + 1 + (len > 0 ? len : buf.length)).toString("latin1");
  return { ...parseMessage(raw), partial: file.partial };
}

// ---------- Gmail ----------
function walkGmail(p: any): Found {
  const data = p?.body?.data ? Buffer.from(p.body.data, "base64url").toString("utf8") : undefined;
  if (p?.filename) return {};
  if (p?.mimeType === "text/plain" && data) return looksLikeHtml(data) ? { html: data } : { plain: data };
  if (p?.mimeType === "text/html" && data) return { html: data };
  const out: Found = {};
  for (const c of p?.parts ?? []) { const r = walkGmail(c); out.plain ??= r.plain; out.html ??= r.html; }
  return out;
}

export type EmailBody = { from: string; subject: string; date: string; account: string; body: string; html?: string; note?: string };

/** `full` keeps quoted history and returns sanitized HTML (for reading); default trims for reply drafting. */
export async function emailBody(id: string, opts: { full?: boolean } = {}): Promise<EmailBody> {
  const row = db.query("SELECT * FROM emails WHERE id = ?").get(id) as any;
  if (!row) throw new Error("Email not found (it may have synced away). Refresh and try again.");
  const snippet = String(row.snippet ?? "").trim();
  let text = "", html: string | undefined, note: string | undefined;
  try {
    if (row.account === config.schoolEmail || (config.outlookEmail && row.account === config.outlookEmail)) {
      const r = appleBody(row.account, Number(id.split(":").pop()));
      text = r.text; html = r.html;
      if (!text.trim() && !html) note = r.partial ? "Apple Mail has only downloaded part of this message (likely attachments only). Open it in Mail to fetch the rest." : "This message has no readable text.";
    } else {
      const msgId = id.slice(row.account.length + 1);
      const m = await gapi(row.account, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=full`);
      const t = walkGmail(m.payload);
      text = t.plain && t.plain.trim() ? t.plain : t.html ? htmlToText(t.html) : "";
      html = t.html;
      if (!text.trim() && !html) { text = m.snippet ?? ""; note = "This message has no readable text body; showing the preview."; }
    }
  } catch (e) {
    note = e instanceof NoBody ? e.message : `Couldn't load the full message (${(e as Error).message}).`;
  }
  if (!text.trim() && !html) {
    text = snippet || "(No preview text available.)";
    note = `${note ?? "Body unavailable."} Showing the synced preview.`;
  }
  const limit = opts.full ? 200_000 : MAX;
  const body = opts.full ? text.trim() : stripQuoted(text);
  return {
    from: row.from_addr, subject: row.subject, date: row.date, account: row.account,
    body: body.slice(0, limit) || snippet, ...(opts.full && html ? { html: sanitizeHtml(html).slice(0, 600_000) } : {}), ...(note ? { note } : {}),
  };
}
