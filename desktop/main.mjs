// College Dashboard desktop shell.
// The dashboard UI (served by the always-on service at localhost:4321) fills the window. On top of it
// sit native web views: a tabbed browser and the selected AI chat, positioned into "slots" the UI reports.
import { app, BrowserWindow, WebContentsView, ipcMain, clipboard, shell, session, Menu, nativeImage } from "electron";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { watchForConfirmation } from "./apply/runner.mjs";
import { autofillPage } from "./apply/autofill.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const DASH = process.env.DASHBOARD_URL ?? "http://localhost:4321";
const ASSISTANTS = {
  claude: { name: "Claude", url: "https://claude.ai/new" },
  openai: { name: "ChatGPT", url: "https://chatgpt.com/" },
};
const PARTITION = "persist:workspace"; // one cookie jar: sign in to sites and assistants once
// Plain Chrome user agent: some sign-in pages (Google) refuse browsers that announce Electron.
const CHROME_UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
// Popups from these hosts stay real popups (OAuth/SSO flows need window.opener).
const AUTH_HOSTS = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|(?:sso|login|idp|cas|shibboleth)\.[\w-]+\.edu|okta\.com|duosecurity\.com|appleid\.apple\.com|claude\.ai|anthropic\.com|chatgpt\.com|openai\.com|auth0\.com)$/i;

app.setName("College Dashboard");
let win;
const assistantViews = new Map();
let assistantProvider = "claude";
const tabs = new Map(); // id -> { view, favicon, started }; Map order is tab order
let activeId = null;
let nextId = 1;
const closedTabs = []; // most recent last, for Reopen Closed Tab
const slots = { browser: null, assistant: null };
let overlayLeft = 0; // the hover-expanded sidebar covers the window up to this x; native views start after it
const tabsFile = () => join(app.getPath("userData"), "tabs.json");

// ---------- helpers ----------
/**
 * Links that are not web pages go to the system only for these schemes. Anything else (file:, smb:, an app's own
 * URL scheme) is ignored: a web page or an email must not be able to open local files or launch other apps.
 */
const EXTERNAL_SCHEMES = new Set(["mailto:", "message:", "tel:", "sms:", "facetime:", "zoommtg:", "msteams:", "webex:"]);
function openOutside(url) {
  try {
    const { protocol } = new URL(url);
    if (protocol === "https:" || protocol === "http:" || EXTERNAL_SCHEMES.has(protocol)) return void shell.openExternal(url);
  } catch {}
  console.warn("[main] refused to open a link with an unsupported scheme:", String(url).slice(0, 80));
}

/** Web pages in the workspace get no camera, microphone, location, MIDI, HID, USB or serial access. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen", "pointerLock", "notifications"]);
function lockPermissions(ses) {
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  ses.setDevicePermissionHandler(() => false);
}
const send = (ch, payload) => win?.webContents.send(ch, payload);
const isBlankUrl = (u) => !u || u === "about:blank";
/** A view's WebContents, or null once it has been closed or destroyed (a page can close its own tab, or crash). */
const liveContents = (view) => { const wc = view?.webContents; return wc && !wc.isDestroyed() ? wc : null; };

// An uncaught error in the main process would otherwise pop a modal dialog. Log it and carry on.
process.on("uncaughtException", (error) => console.error("[main] uncaught exception:", error));
process.on("unhandledRejection", (reason) => console.error("[main] unhandled rejection:", reason));

function tabState() {
  return [...tabs.entries()].flatMap(([id, t]) => {
    const wc = liveContents(t.view);
    if (!wc) return [];
    const url = wc.getURL();
    const blank = isBlankUrl(url) && !t.started;
    return [{
      id, url: blank ? "" : url, title: blank ? "New Tab" : wc.getTitle() || url, favicon: t.favicon ?? null,
      loading: wc.isLoading(), blank,
      canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(),
      active: id === activeId,
      application: tabApplication(id),
    }];
  });
}

let saveTimer;
function broadcastTabs() {
  send("tabs", tabState());
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const state = tabState().filter((t) => !t.blank);
      writeFileSync(tabsFile(), JSON.stringify({
        urls: state.map((t) => t.url),
        applications: state.map((t) => t.application?.id ?? null),
        active: state.findIndex((t) => t.active),
      }));
    } catch {}
  }, 500);
}

/** A slot rectangle minus whatever the sidebar overlay currently covers on the left. */
function visibleBounds(rect) {
  if (!rect || overlayLeft <= rect.x) return rect;
  const cut = overlayLeft - rect.x;
  return cut >= rect.width ? null : { ...rect, x: overlayLeft, width: rect.width - cut };
}

function applyLayout() {
  const browser = visibleBounds(slots.browser);
  for (const [id, t] of tabs) {
    const wc = liveContents(t.view);
    if (!wc) continue; // closed under us; its "destroyed" handler removes the tab
    const blank = isBlankUrl(wc.getURL()) && !t.started;
    const show = id === activeId && !!browser && !blank; // blank tabs show the dashboard's New Tab page
    t.view.setVisible(show);
    if (show) t.view.setBounds(browser);
  }
  const assistant = visibleBounds(slots.assistant);
  for (const [provider, view] of assistantViews) {
    if (!liveContents(view)) continue;
    const show = provider === assistantProvider && !!assistant;
    view.setVisible(show);
    if (show) view.setBounds(assistant);
  }
}

function wirePopups(wc, openerTab = null) {
  wc.setWindowOpenHandler(({ url, disposition }) => {
    try {
      if (AUTH_HOSTS.test(new URL(url).hostname)) {
        return { action: "allow", overrideBrowserWindowOptions: { width: 520, height: 720, webPreferences: { partition: PARTITION } } };
      }
    } catch {}
    if (/^https?:/i.test(url)) {
      const id = newTab(url, { activate: disposition !== "background-tab", index: openerTab ? tabIndex(openerTab) + 1 : undefined });
      // A company site opened from an application tab (LinkedIn's Apply button) stays part of that application.
      const parent = openerTab && applicationTabs.get(openerTab);
      if (parent) linkApplication(id, parent.id, "Opened from the application tab.");
    } else openOutside(url);
    return { action: "deny" };
  });
}

const tabIndex = (id) => [...tabs.keys()].indexOf(id);

function newTab(url = "", { activate = true, index } = {}) {
  const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, plugins: true } });
  const id = nextId++;
  const t = { view, favicon: null, started: false };
  if (index != null && index >= 0 && index < tabs.size) {
    const entries = [...tabs.entries()];
    entries.splice(index, 0, [id, t]);
    tabs.clear();
    for (const [k, v] of entries) tabs.set(k, v);
  } else tabs.set(id, t);
  win.contentView.addChildView(view);
  const wc = view.webContents;
  wc.setUserAgent(CHROME_UA);
  wirePopups(wc, id);
  for (const ev of ["page-title-updated", "did-start-loading", "did-stop-loading", "did-navigate", "did-navigate-in-page"]) {
    wc.on(ev, broadcastTabs);
  }
  wc.on("did-stop-loading", applyLayout);
  // A page can close its own tab (window.close()) or its renderer can die; drop the tab so nothing touches it again.
  wc.once("destroyed", () => dropTab(id));
  wc.on("page-favicon-updated", (_e, favicons) => { t.favicon = favicons.find((f) => /^(https?|data):/.test(f)) ?? null; broadcastTabs(); });
  wc.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    try { if (new URL(details.url).host !== new URL(wc.getURL()).host) t.favicon = null; } catch { t.favicon = null; }
  });
  if (url) loadIn(id, url);
  if (activate) activeId = id;
  applyLayout();
  broadcastTabs();
  return id;
}

function loadIn(id, url) {
  const t = tabs.get(id);
  if (!t) return;
  if (!/^https?:\/\//i.test(String(url))) { openOutside(url); return; } // workspace tabs only show web pages
  t.started = true;
  liveContents(t.view)?.loadURL(url).catch(() => {});
  applyLayout();
}

/** Remove a tab whose WebContents is already gone. */
function dropTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  const order = [...tabs.keys()];
  const at = order.indexOf(id);
  try { win?.contentView.removeChildView(t.view); } catch {}
  tabs.delete(id);
  applicationTabs.get(id)?.stopWatch?.();
  applicationTabs.delete(id);
  if (activeId === id) {
    const rest = order.filter((k) => k !== id);
    activeId = rest[Math.min(at, rest.length - 1)] ?? null;
  }
  applyLayout();
  broadcastTabs();
}

function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  const wc = liveContents(t.view);
  if (!wc) return dropTab(id);
  const url = wc.getURL();
  if (!isBlankUrl(url)) closedTabs.push({ url, index: tabIndex(id) });
  if (closedTabs.length > 25) closedTabs.shift();
  const order = [...tabs.keys()];
  const at = order.indexOf(id);
  win.contentView.removeChildView(t.view);
  wc.close();
  tabs.delete(id);
  applicationTabs.get(id)?.stopWatch?.();
  applicationTabs.delete(id);
  if (activeId === id) {
    // Like Chrome: the tab to the right takes over, else the one to the left.
    const rest = order.filter((k) => k !== id);
    activeId = rest[Math.min(at, rest.length - 1)] ?? null;
  }
  applyLayout();
  broadcastTabs();
}

function reopenClosedTab() {
  const last = closedTabs.pop();
  if (last) newTab(last.url, { index: last.index });
}

function moveTab(id, to) {
  if (!tabs.has(id)) return;
  const entries = [...tabs.entries()];
  const from = entries.findIndex(([k]) => k === id);
  const [entry] = entries.splice(from, 1);
  entries.splice(Math.max(0, Math.min(to, entries.length)), 0, entry);
  tabs.clear();
  for (const [k, v] of entries) tabs.set(k, v);
  broadcastTabs();
}

function selectTab(id) {
  if (!tabs.has(id)) return;
  activeId = id;
  applyLayout();
  broadcastTabs();
}

/** ⌘1–⌘8 pick that tab; ⌘9 always picks the last one. */
function selectTabNumber(n) {
  const order = [...tabs.keys()];
  const id = n === 9 ? order.at(-1) : order[n - 1];
  if (id != null) { selectTab(id); send("go-workspace"); }
}

function cycleTab(step) {
  const order = [...tabs.keys()];
  if (order.length < 2) return;
  selectTab(order[(order.indexOf(activeId) + step + order.length) % order.length]);
}

const activeTab = () => (activeId ? liveContents(tabs.get(activeId)?.view) : null);
const browserShowing = () => !!slots.browser;

/** New blank tab with the address bar focused, like ⌘T in Chrome. */
function openBlankTab() {
  newTab();
  send("go-workspace");
  focusAddressBar();
}

function focusAddressBar() {
  win.webContents.focus(); // move keyboard focus off the page view and into the dashboard UI
  send("focus-url");
}

function ensureAssistant(provider = assistantProvider) {
  if (!ASSISTANTS[provider]) provider = "claude";
  assistantProvider = provider;
  if (!assistantViews.has(provider)) {
    const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true } });
    assistantViews.set(provider, view);
    win.contentView.addChildView(view);
    view.webContents.setUserAgent(CHROME_UA);
    wirePopups(view.webContents);
    view.webContents.loadURL(ASSISTANTS[provider].url).catch(() => {});
  }
  applyLayout();
  return assistantViews.get(provider);
}

/** Put text into the selected assistant's message box. Never presses send. */
async function assistantCompose({ text, provider = assistantProvider }) {
  const view = ensureAssistant(provider);
  send("assistant-open");
  const wc = view.webContents;
  if (wc.isLoading()) await new Promise((r) => wc.once("did-stop-loading", r));
  // Only ever target the chat composer itself, never other fields (login forms, captcha widgets).
  const found = await wc.executeJavaScript(`(() => {
    if (/^\\/(login|logout|auth|magic-link|onboarding)/.test(location.pathname)) return false;
    const el = ${JSON.stringify(provider)} === 'openai'
      ? (document.querySelector('#prompt-textarea[contenteditable="true"]') || document.querySelector('textarea#prompt-textarea') || document.querySelector('div.ProseMirror[contenteditable="true"]'))
      : (document.querySelector('[data-testid="chat-input"][contenteditable="true"]') || document.querySelector('div.ProseMirror[contenteditable="true"]'));
    if (!el || el.offsetParent === null) return false;
    el.focus();
    if (el.isContentEditable) { const sel = window.getSelection(); sel.selectAllChildren(el); sel.collapseToEnd(); }
    return true;
  })()`).catch(() => false);
  if (!found) return { ok: false, error: `Couldn't find ${ASSISTANTS[provider].name}'s message box. Sign in in the side panel first.` };
  wc.focus();
  if (text) wc.insertText(text);
  return { ok: true };
}

/** What the capture shortcuts act on: the workspace tab when it is on screen, else the dashboard window itself. */
function captureTarget() {
  const tab = activeTab();
  if (tab && browserShowing() && !tab.isDestroyed() && !isBlankUrl(tab.getURL())) return tab;
  return win?.webContents ?? null;
}

/** Capture the full scrollable page (not just the viewport) via CDP; falls back to the visible area. */
async function captureFull(wc) {
  const dbg = wc.debugger;
  let attached = false;
  try {
    if (!dbg.isAttached()) { dbg.attach("1.3"); attached = true; }
    const m = await dbg.sendCommand("Page.getLayoutMetrics");
    const size = m.cssContentSize ?? m.contentSize;
    const width = Math.ceil(size.width), height = Math.min(Math.ceil(size.height), 16000);
    const shot = await dbg.sendCommand("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: true, fromSurface: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    const img = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
    if (!img.isEmpty()) return img;
  } catch {} finally {
    if (attached) { try { dbg.detach(); } catch {} }
  }
  return wc.capturePage();
}

/** Screenshots go to the clipboard only (nothing is written to disk), ready to paste into any chat. */
function copyImage(img) {
  if (!img || img.isEmpty()) return { ok: false, error: "The screenshot was empty." };
  clipboard.writeImage(img);
  return { ok: true };
}

async function pageText(wc) {
  return wc.executeJavaScript(`(() => {
    const sel = String(window.getSelection() || '').trim();
    const body = (document.querySelector('main, article, #content, [role=main]') || document.body).innerText || '';
    return { selection: sel, text: body.replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 20000), title: document.title, url: location.href };
  })()`);
}

// ---------- IPC from the dashboard UI ----------
ipcMain.on("slot", (_e, name, rect) => {
  slots[name] = rect && rect.width > 0 && rect.height > 0
    ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
    : null;
  if (name === "assistant" && slots.assistant) ensureAssistant();
  applyLayout();
});
ipcMain.on("overlay", (_e, left) => {
  overlayLeft = Number.isFinite(left) && left > 0 ? Math.round(left) : 0;
  applyLayout();
});
// Drag a resume or cover letter PDF from the dashboard straight into an upload field on an application page.
const DRAG_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAQElEQVR4nO3UsQ0AIAwDwYyT/adgodRhBqQIKO4l91c5Qr9WVT05AAAAAAAAgGPAyuzJAQAAHAOe/wDAc4ButQHXCeJ30uGdBwAAAABJRU5ErkJggg==";
let libraryDir = null; // learned from the dashboard, which owns the job-search folder setting
const loadLibraryDir = () => fetch(`${DASH}/api/documents`).then((r) => r.json()).then((d) => { if (d.dir) libraryDir = d.dir; }).catch(() => {});
app.whenReady().then(loadLibraryDir);
ipcMain.on("files:drag", (e, path) => {
  if (!libraryDir) { loadLibraryDir(); return; }
  if (typeof path !== "string" || !path.startsWith(libraryDir + "/") || path.includes("/../") || !path.endsWith(".pdf") || !existsSync(path)) return;
  e.sender.startDrag({ file: path, icon: nativeImage.createFromDataURL(DRAG_ICON) });
});
ipcMain.handle("tabs:list", () => tabState());
ipcMain.handle("tabs:new", (_e, url) => newTab(typeof url === "string" ? url : ""));
ipcMain.handle("tabs:select", (_e, id) => selectTab(id));
ipcMain.handle("tabs:close", (_e, id) => closeTab(id));
ipcMain.handle("tabs:move", (_e, id, to) => moveTab(id, to));
ipcMain.handle("tabs:reopen", () => reopenClosedTab());
ipcMain.handle("nav", (_e, action, url) => {
  const wc = activeTab();
  if (!wc && action === "go") return newTab(url);
  if (!wc) return;
  if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (action === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  if (action === "reload") wc.reload();
  if (action === "stop") wc.stop();
  if (action === "external") {
    // Hand the page to the default browser (for sites whose bot check will not pass inside this app).
    const href = wc.getURL();
    if (/^https?:/i.test(href) && !href.startsWith(DASH) && !href.startsWith("http://127.0.0.1:4321")) shell.openExternal(href);
  }
  if (action === "go" && url) { loadIn(activeId, url); wc.focus(); }
});
// Open a link in the workspace (from Courses, Inbox, etc.).
ipcMain.handle("open", (_e, url) => { newTab(url); send("go-workspace"); });
ipcMain.handle("handshake:capture", async (_e, url) => {
  const { capturePage, isHandshakeUrl } = await import("./handshake.mjs");
  if (!isHandshakeUrl(url)) return { error: "Only Handshake pages can be read." };
  return capturePage(PARTITION, url).catch((error) => ({ error: String(error?.message ?? error) }));
});
ipcMain.handle("handshake:lookup", async (_e, ids, query) => {
  const { lookupPostings } = await import("./handshake.mjs");
  return lookupPostings(PARTITION, Array.isArray(ids) ? ids : [], String(query ?? "")).catch((error) => ({ error: String(error?.message ?? error) }));
});
ipcMain.handle("assistant:provider", (_e, provider) => { ensureAssistant(provider); buildMenu(); });
ipcMain.handle("assistant:compose", (_e, text, provider) => assistantCompose({ text, provider }));
ipcMain.handle("assistant:home", (_e, provider = assistantProvider) => {
  const view = ensureAssistant(provider);
  view.webContents.loadURL(ASSISTANTS[assistantProvider].url);
  send("assistant-open");
});
ipcMain.handle("capture:shot", async () => {
  const wc = captureTarget();
  if (!wc) return null;
  const img = await wc.capturePage();
  return img.toDataURL();
});
ipcMain.handle("capture:copy", (_e, dataUrl) => copyImage(nativeImage.createFromDataURL(String(dataUrl))));
ipcMain.handle("capture:page", async () => {
  const wc = captureTarget();
  if (!wc) return { ok: false, error: "Open a page in the browser first." };
  return copyImage(await captureFull(wc));
});
ipcMain.handle("capture:text", async (_e, template, provider) => {
  const wc = captureTarget();
  if (!wc) return { ok: false, error: "Open a page in the browser first." };
  const p = await pageText(wc).catch(() => null);
  if (!p) return { ok: false, error: "Couldn't read this page's text." };
  const what = p.selection ? "Selected text" : "Page text";
  return assistantCompose({ text: `${template ?? ""}\n\n${what} from "${p.title}" (${p.url}):\n"""\n${p.selection || p.text}\n"""`, provider });
});

// ---------- applications ----------
async function api(path, body) {
  const r = await fetch(DASH + path, body
    ? { method: "POST", headers: { "x-dashboard": "1", "content-type": "application/json" }, body: JSON.stringify(body) }
    : {});
  const result = await r.json().catch(() => null);
  if (!result) throw new Error(`Dashboard request failed (${r.status}).`);
  return result;
}

const applicationTabs = new Map(); // tab id -> { id, note, stopWatch }

function tabApplication(tabId) {
  const entry = applicationTabs.get(tabId);
  if (entry) return { id: entry.id, note: entry.note, status: entry.status ?? "open" };
}

function noteApplication(tabId, patch) {
  const entry = applicationTabs.get(tabId);
  if (!entry) return;
  Object.assign(entry, patch);
  broadcastTabs();
  send("apply-progress", { id: entry.id, ...patch });
}

/** Tie a tab to an application: Autofill uses its documents, and a confirmation page marks it submitted. */
function linkApplication(tabId, applicationId, note) {
  applicationTabs.get(tabId)?.stopWatch?.();
  const entry = { id: applicationId, note };
  applicationTabs.set(tabId, entry);
  const wc = liveContents(tabs.get(tabId)?.view);
  if (wc) entry.stopWatch = watchForConfirmation(wc, async () => {
    try {
      const result = await api(`/api/apply/${applicationId}/submitted`, {});
      if (result.error) throw new Error(result.error);
      noteApplication(tabId, { status: "submitted", note: "Submitted. The tracker is updated." });
    } catch (error) {
      noteApplication(tabId, { note: `Saw a confirmation page, but the tracker update failed: ${error.message}` });
    }
  }, 240);
  broadcastTabs();
}

/** LinkedIn (signed in) embeds the employer's apply link in the page data; use it when it is there. */
async function linkedInEmployerUrl(wc) {
  const raw = await wc.executeJavaScript(`(() => {
    const text = [...document.querySelectorAll("code")].map((c) => c.textContent).join("\\n") + document.documentElement.innerHTML;
    const m = text.match(/"companyApplyUrl"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"/) || text.match(/&quot;companyApplyUrl&quot;:&quot;(.+?)&quot;/);
    return m ? m[1] : null;
  })()`).catch(() => null);
  if (!raw) return null;
  try {
    const url = new URL(JSON.parse(`"${raw.replace(/&amp;/g, "&")}"`));
    return /^https?:$/.test(url.protocol) && !/(^|\.)linkedin\.com$/.test(url.hostname) ? url.toString() : null;
  } catch { return null; }
}

ipcMain.handle("apply:open", async (_e, id) => {
  const existing = [...applicationTabs].find(([, entry]) => entry.id === id);
  if (existing && tabs.has(existing[0]) && !isBlankUrl(liveContents(tabs.get(existing[0]).view)?.getURL())) {
    selectTab(existing[0]);
    send("go-workspace", { application: true });
    return { ok: true };
  }
  const tabId = existing && tabs.has(existing[0]) ? existing[0] : newTab();
  selectTab(tabId);
  linkApplication(tabId, id, "Finding the employer's application page…");
  send("go-workspace", { application: true });
  let target;
  try { target = await api(`/api/apply/${id}/open-url`); }
  catch (error) { noteApplication(tabId, { note: error.message }); return { ok: false, error: error.message }; }
  if (target.error) { noteApplication(tabId, { note: target.error }); return { ok: false, error: target.error }; }
  if (!tabs.has(tabId)) return { ok: false };
  if (target.status === "closed" || !/^https?:\/\//i.test(target.url ?? "")) {
    const error = target.status === "closed" ? "The employer has closed this posting." : "No application destination was found.";
    noteApplication(tabId, { note: error });
    return { ok: false, error };
  }
  linkApplication(tabId, id, target.source === "employer"
    ? "Opened the employer's site. Press Autofill on each page; you submit."
    : target.route === "manual" ? "Complete Easy Apply in LinkedIn." : "Opened the original listing. Use its Apply button to continue.");
  if (target.source === "listing" && target.route !== "manual" && /(^|\.)linkedin\.com$/i.test(new URL(target.url).hostname)) {
    const wc = liveContents(tabs.get(tabId)?.view);
    if (!wc) return { ok: false, error: "The application tab was closed." };
    wc.once("did-stop-loading", async () => {
      const from = wc.getURL();
      if (!/^https?:\/\//i.test(from) || !/(^|\.)linkedin\.com$/i.test(new URL(from).hostname)) return;
      const employer = await linkedInEmployerUrl(wc);
      if (employer && tabs.has(tabId) && wc.getURL() === from) {
        loadIn(tabId, employer);
        noteApplication(tabId, { note: "Opened the employer's site from LinkedIn. Press Autofill on each page; you submit." });
      }
    });
  }
  loadIn(tabId, target.url);
  return { ok: true };
});

ipcMain.handle("apply:close", (_e, id) => {
  for (const [tabId, entry] of [...applicationTabs]) if (entry.id === id) closeTab(tabId);
});

/** Autofill the active tab's page. Never submits, never types passwords, never solves captchas. */
ipcMain.handle("apply:autofill", async () => {
  const wc = activeTab();
  if (!wc || !activeId) return { error: "Open a page in the browser first." };
  const tabId = activeId;
  const linked = applicationTabs.get(tabId);
  let context;
  try { context = await api(`/api/apply/autofill${linked ? `?application=${linked.id}` : ""}`); }
  catch (error) { return { error: error.message }; }
  if (context.error) return { error: context.error };
  const report = await autofillPage(wc, context).catch((error) => ({ error: error.message }));
  if (linked && !report.error) {
    api(`/api/apply/${linked.id}/progress`, { line: `autofill on ${new URL(wc.getURL()).hostname}: filled ${report.filled.length}, left ${report.left.length}` }).catch(() => {});
  }
  return { ...report, application: context.application };
});

// ---------- window & menu ----------
function buildMenu() {
  const toRenderer = (ch) => () => send(ch);
  const name = ASSISTANTS[assistantProvider].name;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu", submenu: [
      { role: "about" },
      { label: "Open at Login", type: "checkbox", checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
      { type: "separator" }, { role: "hide" }, { role: "quit" },
    ] },
    { role: "editMenu" },
    { label: "Browser", submenu: [
      { label: "New Tab", accelerator: "CmdOrCtrl+T", click: openBlankTab },
      { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: () => { reopenClosedTab(); send("go-workspace"); } },
      { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => { if (browserShowing() && activeId) closeTab(activeId); } },
      { label: "Open Location…", accelerator: "CmdOrCtrl+L", click: () => { send("go-workspace"); focusAddressBar(); } },
      { type: "separator" },
      { label: "Reload Page", accelerator: "CmdOrCtrl+R", click: () => (browserShowing() ? activeTab()?.reload() : win.webContents.reload()) },
      { label: "Back", accelerator: "CmdOrCtrl+[", click: () => activeTab()?.navigationHistory.goBack() },
      { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => activeTab()?.navigationHistory.goForward() },
      { type: "separator" },
      { label: "Next Tab", accelerator: "CmdOrCtrl+Shift+]", click: () => cycleTab(1) },
      { label: "Previous Tab", accelerator: "CmdOrCtrl+Shift+[", click: () => cycleTab(-1) },
      { label: "Next Tab", accelerator: "Ctrl+Tab", visible: false, acceleratorWorksWhenHidden: true, click: () => cycleTab(1) },
      { label: "Previous Tab", accelerator: "Ctrl+Shift+Tab", visible: false, acceleratorWorksWhenHidden: true, click: () => cycleTab(-1) },
      { label: "Select Tab", submenu: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
        label: n === 9 ? "Last Tab" : `Tab ${n}`, accelerator: `CmdOrCtrl+${n}`, click: () => selectTabNumber(n),
      })) },
      { type: "separator" },
      { label: "Autofill This Page", accelerator: "CmdOrCtrl+Shift+F", click: toRenderer("autofill") },
      { label: "Copy Screenshot of Region", accelerator: "CmdOrCtrl+Shift+S", click: toRenderer("capture-region") },
      { label: "Copy Screenshot of Page", accelerator: "CmdOrCtrl+Shift+P", click: toRenderer("capture-page") },
      { type: "separator" },
      { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+\\", click: toRenderer("sidebar-toggle") },
      { label: "Reload Dashboard", accelerator: "CmdOrCtrl+Shift+R", click: () => win.webContents.reload() },
      { label: "Dashboard DevTools", accelerator: "CmdOrCtrl+Alt+I", click: () => win.webContents.openDevTools({ mode: "detach" }) },
    ] },
    { label: "AI", submenu: [
      { label: `Toggle ${name} Panel`, accelerator: "CmdOrCtrl+J", click: toRenderer("assistant-toggle") },
      { label: `Send Selection/Text to ${name}`, accelerator: "CmdOrCtrl+Shift+E", click: toRenderer("capture-text") },
      { label: `New ${name} Chat`, click: () => {
        const view = ensureAssistant(); view.webContents.loadURL(ASSISTANTS[assistantProvider].url); send("assistant-open");
      } },
    ] },
    { role: "windowMenu" },
  ]));
}

async function loadDashboard() {
  for (let i = 0; ; i++) {
    try { await win.loadURL(DASH); return; }
    catch { await new Promise((r) => setTimeout(r, Math.min(5000, 500 * (i + 1)))); } // service still starting
  }
}

function restoreTabs() {
  try {
    if (!existsSync(tabsFile())) return;
    const { urls, active, applications } = JSON.parse(readFileSync(tabsFile(), "utf8"));
    if (!Array.isArray(urls)) return;
    urls.forEach((u, i) => {
      if (typeof u !== "string" || !/^https?:\/\//i.test(u)) return;
      const tabId = newTab(u, { activate: i === active || (active < 0 && i === urls.length - 1) });
      const applicationId = Array.isArray(applications) ? applications[i] : null;
      if (!Number.isSafeInteger(applicationId) || applicationId < 1) return;
      void api(`/api/apply/${applicationId}/status`).then((item) => {
        if (item.status && item.status !== "submitted" && tabs.has(tabId)) linkApplication(tabId, applicationId, "Resumed application.");
      }).catch(() => {});
    });
  } catch {}
}

/**
 * Handshake's sign-in is a session cookie, which Electron discards when the app quits, so every relaunch signed the user out.
 * Keep Handshake's own cookies (and no other site's) for two weeks, the way a "keep me signed in" box does.
 */
function keepHandshakeSignIn() {
  const jar = session.fromPartition(PARTITION).cookies;
  let timer;
  const persist = async () => {
    for (const cookie of await jar.get({}).catch(() => [])) {
      const host = cookie.domain.replace(/^\./, "");
      if (!cookie.session || !/(^|\.)joinhandshake\.com$/.test(host)) continue;
      await jar.set({
        url: `https://${host}${cookie.path}`, name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path,
        secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, expirationDate: Date.now() / 1000 + 14 * 86400,
      }).catch(() => {});
    }
  };
  jar.on("changed", (_e, cookie) => {
    if (!/(^|\.)joinhandshake\.com$/.test(cookie.domain.replace(/^\./, "")) || !cookie.session) return;
    clearTimeout(timer);
    timer = setTimeout(persist, 1500);
  });
  persist();
}

app.whenReady().then(async () => {
  session.fromPartition(PARTITION).setUserAgent(CHROME_UA);
  lockPermissions(session.fromPartition(PARTITION));
  lockPermissions(session.defaultSession);
  keepHandshakeSignIn();
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 1000, minHeight: 640, title: "College Dashboard",
    backgroundColor: "#0f1419",
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  // Links clicked in the dashboard open in the workspace browser; message:// opens Apple Mail.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !url.startsWith(DASH)) { newTab(url); send("go-workspace"); }
    else openOutside(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(DASH) && !url.startsWith("http://127.0.0.1:4321")) {
      e.preventDefault();
      if (/^https?:/i.test(url)) { newTab(url); send("go-workspace"); } else openOutside(url);
    }
  });
  // "Connect Google account" is a link to the dashboard server, which answers with a redirect to accounts.google.com. A redirect does not
  // raise will-navigate, so Google's sign-in used to load inside this window, where Google refuses it as an embedded browser. Send it to the
  // default browser instead; the server keeps the sign-in state, so the account connects from there and shows up here on the next refresh.
  win.webContents.on("will-redirect", (e, url) => {
    let host = "";
    try { host = new URL(url).hostname; } catch {}
    if (/^https?:/i.test(url) && /(^|\.)accounts\.google\.com$/i.test(host)) { e.preventDefault(); shell.openExternal(url); }
  });
  win.webContents.on("did-finish-load", () => { broadcastTabs(); applyLayout(); });
  buildMenu();
  restoreTabs();
  await loadDashboard();
});

app.on("window-all-closed", () => app.quit());
