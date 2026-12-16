// Reads Handshake job search results through the signed-in workspace session (the same cookie jar as the browser tabs).
// Read-only: it only loads search and posting pages the way a browser tab does, a handful of pages per run, and never applies,
// saves, messages or changes anything on the account.
import { BrowserWindow } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Your school's Handshake host: HANDSHAKE_URL from the environment or the project's .env. */
function handshakeHost() {
  let value = process.env.HANDSHAKE_URL;
  const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
  if (!value && existsSync(envFile)) value = /^\s*HANDSHAKE_URL\s*=\s*["']?([^"'\s]+)/m.exec(readFileSync(envFile, "utf8"))?.[1];
  return (value || "https://app.joinhandshake.com").replace(/\/$/, "");
}
const HOST = handshakeHost();

/** Load one page in a hidden window and hand back everything the page itself fetched as JSON, plus its visible text. */
export async function capturePage(partition, url, { settleMs = 6000, timeoutMs = 45000 } = {}) {
  const win = new BrowserWindow({ show: false, width: 1300, height: 900, webPreferences: { partition, sandbox: true } });
  const wc = win.webContents;
  const responses = [];
  const pending = new Map();
  const bodies = new Map(); // request id -> the GraphQL request that produced a response
  try {
    await wc.loadURL("about:blank"); // attach the debugger to a live page, not to a window that has not started yet
    wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Network.enable");
    wc.debugger.on("message", (_e, method, params) => {
      if (method === "Network.requestWillBeSent" && /\/hs\/graphql/.test(params.request.url)) bodies.set(params.requestId, params.request.postData ?? "");
      if (method === "Network.responseReceived") {
        const type = params.response.mimeType ?? "";
        if (/json/i.test(type) && /\/hs\/graphql/.test(params.response.url)) pending.set(params.requestId, { url: params.response.url, status: params.response.status });
      }
      if (method === "Network.loadingFinished" && pending.has(params.requestId)) {
        const meta = pending.get(params.requestId);
        wc.debugger.sendCommand("Network.getResponseBody", { requestId: params.requestId })
          .then((r) => responses.push({ ...meta, request: bodies.get(params.requestId) ?? "", body: r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body }))
          .catch(() => {});
      }
    });
    await Promise.race([
      wc.loadURL(url),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Handshake page timed out.")), timeoutMs)),
    ]).catch((error) => { if (!/ERR_ABORTED/.test(String(error))) throw error; });
    await new Promise((r) => setTimeout(r, settleMs));
    const text = await wc.executeJavaScript("document.body ? document.body.innerText : ''").catch(() => "");
    const finalUrl = wc.getURL();
    return { url: finalUrl, title: wc.getTitle(), signedIn: !/\/(login|logout)\b|\/sso\b/.test(new URL(finalUrl).pathname), text, responses };
  } finally {
    try { wc.debugger.detach(); } catch {}
    win.destroy();
  }
}

export const handshakeSearchUrl = (query, page = 1, perPage = 25) =>
  `${HOST}/job-search?${new URLSearchParams({ query, page: String(page), per_page: String(perPage) })}`;

/** Only Handshake pages are ever loaded, and only over https. */
export const isHandshakeUrl = (url) => { try { const u = new URL(url); return u.protocol === "https:" && /(^|\.)joinhandshake\.com$/.test(u.hostname); } catch { return false; } };

/**
 * Look up a few Handshake postings with one small read-only query each, from inside a loaded Handshake page so the signed-in session applies.
 * Sequential and paced, like someone clicking through. The query text comes from the dashboard server and must be a plain read.
 */
export async function lookupPostings(partition, ids, query, { gapMs = 400 } = {}) {
  if (!/^\s*query\b/.test(query) || /\b(mutation|subscription)\b/i.test(query)) throw new Error("Only read queries are allowed.");
  const safe = ids.filter((id) => /^\d{1,12}$/.test(String(id))).slice(0, 150);
  const win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { partition, sandbox: true } });
  try {
    await win.webContents.loadURL(`${HOST}/home`);
    await new Promise((r) => setTimeout(r, 3000));
    if (/\/(login|logout)\b|\/sso\b/.test(new URL(win.webContents.getURL()).pathname)) return { signedIn: false, results: {} };
    const results = await win.webContents.executeJavaScript(`(async (ids, query, gap) => {
      const token = document.querySelector('meta[name="csrf-token"]')?.content;
      const out = {};
      for (const id of ids) {
        try {
          const r = await fetch('/hs/graphql', { method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json', ...(token ? { 'x-csrf-token': token } : {}) },
            body: JSON.stringify({ operationName: 'HsApply', variables: { id }, query }) });
          out[id] = r.ok ? await r.json() : { status: r.status };
        } catch (error) { out[id] = { error: String(error) }; }
        await new Promise((r) => setTimeout(r, gap));
      }
      return out;
    })(${JSON.stringify(safe)}, ${JSON.stringify(query)}, ${gapMs})`);
    return { signedIn: true, results };
  } finally { win.destroy(); }
}
