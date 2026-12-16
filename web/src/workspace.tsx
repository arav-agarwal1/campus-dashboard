import { DeleteApplicationButton } from "./apply";
import { send } from "./ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AutofillReport, desktop, Tab, TEMPLATES, useSlot } from "./desktop";
import { assistantName, useAi } from "./ai";
import { DocumentsList } from "./documents";
import { useData } from "./api";
import { toast } from "./toast";
import { applicationLink } from "./links";

const QUICK = [
  { label: "Canvas", url: `${__SITE__.canvasUrl}/` },
  { label: "School mail", url: __SITE__.schoolMailUrl },
  { label: "Gmail", url: "https://mail.google.com" },
  { label: "Drive", url: "https://drive.google.com" },
  { label: "Docs", url: "https://docs.google.com" },
  { label: "Google", url: "https://www.google.com" },
];

/** Address bar input to a URL: full URLs and host names load directly, anything else is a search. */
export function toUrl(input: string) {
  const s = input.trim();
  if (/^(https?|file|about):/i.test(s)) return s;
  if (/\s/.test(s)) return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (/^[\w-]+(\.[\w-]+)*\.[a-z][a-z0-9-]+(:\d+)?(\/|\?|#|$)/i.test(s)) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/** Region capture: freeze a screenshot of the page and drag a box over the part to copy. */
export function RegionPicker({ shot, onDone, onCancel }: { shot: string; onDone: (dataUrl: string) => void; onCancel: () => void }) {
  const img = useRef<HTMLImageElement>(null);
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onCancel]);
  const pos = (e: React.MouseEvent) => {
    const r = img.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)) };
  };
  function finish() {
    if (!box || box.w < 8 || box.h < 8) { setStart(null); setBox(null); return; }
    const el = img.current!;
    const scale = el.naturalWidth / el.getBoundingClientRect().width; // screenshot is in device pixels
    const c = document.createElement("canvas");
    c.width = Math.round(box.w * scale); c.height = Math.round(box.h * scale);
    c.getContext("2d")!.drawImage(el, box.x * scale, box.y * scale, c.width, c.height, 0, 0, c.width, c.height);
    onDone(c.toDataURL("image/png"));
  }
  return (
    <div className="region">
      <img ref={img} src={shot} alt="" draggable={false}
        onMouseDown={(e) => { const p = pos(e); setStart(p); setBox({ x: p.x, y: p.y, w: 0, h: 0 }); }}
        onMouseMove={(e) => { if (!start) return; const p = pos(e); setBox({ x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }); }}
        onMouseUp={finish} />
      {box && <div className="region-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      <div className="region-hint">Drag over the area to copy · Esc to cancel</div>
    </div>
  );
}

/** Copy a screenshot (region data URL or whole page) to the clipboard and say so. */
export async function copyScreenshot(dataUrl?: string) {
  const r = dataUrl ? await desktop!.capture.copy(dataUrl) : await desktop!.capture.page();
  if (r?.ok) toast("Copied to clipboard. Press ⌘V to paste it anywhere.");
  else toast(r?.error ?? "Couldn't take the screenshot.", "bad");
}

function TabIcon({ tab }: { tab: Tab }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [tab.favicon]);
  if (tab.loading) return <span className="spinner tab-icon" aria-label="Loading" />;
  if (tab.favicon && !broken) return <img className="tab-icon" src={tab.favicon} alt="" onError={() => setBroken(true)} />;
  return <span className="tab-icon tab-icon-blank" aria-hidden />;
}

function TabStrip({ tabs, setTabs, onNewTab }: { tabs: Tab[]; setTabs: (t: Tab[]) => void; onNewTab: () => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const activeId = tabs.find((t) => t.active)?.id;

  // Keep the active tab in view when it changes or new tabs push it off screen.
  useLayoutEffect(() => {
    strip.current?.querySelector<HTMLElement>(`[data-tab="${activeId}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  // A vertical mouse wheel scrolls the strip sideways.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  function dropIndex(e: React.DragEvent, index: number) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientX < r.left + r.width / 2 ? index : index + 1;
  }
  function drop() {
    if (dragId == null || dropAt == null) return;
    const from = tabs.findIndex((t) => t.id === dragId);
    const to = dropAt > from ? dropAt - 1 : dropAt;
    if (to !== from) {
      const next = [...tabs];
      next.splice(to, 0, next.splice(from, 1)[0]!);
      setTabs(next); // show the new order right away; the app confirms it
      desktop!.tabs.move(dragId, to);
    }
    setDragId(null);
    setDropAt(null);
  }

  return (
    <div className="tabstrip">
      <div className="tabs-scroll" ref={strip} role="tablist" aria-label="Browser tabs" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        {tabs.map((t, i) => (
          <div key={t.id} data-tab={t.id} role="tab" aria-selected={t.active} tabIndex={t.active ? 0 : -1} title={t.url || t.title}
            className={`tab${t.active ? " on" : ""}${dragId === t.id ? " dragging" : ""}${dropAt === i && dragId != null ? " drop-before" : ""}${dropAt === i + 1 && i === tabs.length - 1 && dragId != null ? " drop-after" : ""}`}
            draggable
            onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; }}
            onDragOver={(e) => { e.preventDefault(); if (dragId != null) setDropAt(dropIndex(e, i)); }}
            onDragEnd={() => { setDragId(null); setDropAt(null); }}
            onClick={() => desktop!.tabs.select(t.id)}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); desktop!.tabs.close(t.id); } }}
            onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
                if (next) { desktop!.tabs.select(next.id); requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus()); }
              }
              if (e.key === "Delete" || e.key === "Backspace") desktop!.tabs.close(t.id);
            }}>
            <TabIcon tab={t} />
            <span className="tab-title">{t.title || host(t.url)}</span>
            <button className="tab-x" aria-label={`Close ${t.title || "tab"}`} title="Close tab (⌘W)" tabIndex={-1}
              onClick={(e) => { e.stopPropagation(); desktop!.tabs.close(t.id); }}>×</button>
          </div>
        ))}
      </div>
      <button className="tab-new" onClick={onNewTab} aria-label="New tab" title="New tab (⌘T)">+</button>
    </div>
  );
}

function AutofillResult({ report, onClose }: { report: AutofillReport; onClose: () => void }) {
  const [drafting, setDrafting] = useState(false);
  const [draftMessage, setDraftMessage] = useState("");
  const applicationId = report.application?.id;
  const questions = [...new Map(report.left.filter((field) => (field.type === "textarea" || field.type === "text")
    && !field.options?.length && (field.type === "textarea" || /describe|explain|why |tell us|experience|interest/i.test(field.label)))
    .map((field) => [field.label, field])).values()].slice(0, 12);
  async function draft() {
    if (!applicationId) return;
    setDrafting(true);
    setDraftMessage("");
    try {
      const result = await send<{ answers: Record<string, string> }>(`/api/apply/${applicationId}/answers`, { questions });
      const total = Object.keys(result.answers).length;
      setDraftMessage(total ? `${total} answer${total === 1 ? "" : "s"} ready for review.` : "No answers were drafted. Complete the remaining fields yourself.");
    } catch (error) { setDraftMessage((error as Error).message); }
    finally { setDrafting(false); }
  }
  const required = report.left.filter((l) => l.required);
  const summary = [
    `Filled ${report.filled.length} field${report.filled.length === 1 ? "" : "s"}`,
    report.uploaded.length ? `uploaded ${report.uploaded.join(" and ").toLowerCase()}` : "",
    report.left.length ? `${report.left.length} left for you${required.length ? ` (${required.length} required)` : ""}` : "",
  ].filter(Boolean).join(" · ");
  return (
    <div className="autofill-result" role="status">
      <details>
        <summary>
          <b>{summary}</b>
          {report.passwords > 0 && <span className="meta">Enter your password yourself ({report.passwords} field{report.passwords === 1 ? "" : "s"}).</span>}
          {report.captcha && <span className="meta">This page has a captcha for you to complete.</span>}
          {report.confirmation && <span className="meta">This looks like a confirmation page.</span>}
        </summary>
        <div className="autofill-lists">
          <div>
            <h3>Filled</h3>
            {report.filled.length || report.uploaded.length
              ? <ul>{[...report.uploaded.map((u) => `${u} (uploaded)`), ...report.filled].map((f, i) => <li key={i}>{f}</li>)}</ul>
              : <p className="meta">Nothing on this page matched your profile.</p>}
          </div>
          <div>
            <h3>Left for you</h3>
            {report.left.length
              ? <ul>{report.left.map((l, i) => <li key={i}>{l.label}{l.required && <span className="req"> · required</span>}</li>)}</ul>
              : <p className="meta">Nothing.</p>}
          </div>
        </div>
      </details>
      {applicationId && questions.length > 0 && !report.captcha && <div className="row gap">
        <button className="small" disabled={drafting} onClick={draft}>{drafting ? "Drafting…" : "Draft written answers"}</button>
        <a className="button small" href={`${applicationLink(applicationId)}&review=answers`}>Review answers</a>
        {draftMessage && <span className="meta">{draftMessage}</span>}
      </div>}
      <button className="icon-btn" aria-label="Dismiss autofill summary" onClick={onClose}>×</button>
    </div>
  );
}

export function WorkspacePage() {
  const { ai } = useAi();
  const assistant = assistantName(ai.provider);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState(false);
  const [template, setTemplate] = useState(() => localStorage.getItem("ws-template") ?? "explain");
  const [shot, setShot] = useState<string | null>(null);
  const [autofill, setAutofill] = useState<{ tabId: number; report: AutofillReport } | null>(null);
  const [filling, setFilling] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const slotRef = useSlot("browser", !shot); // hide the native page while the region picker shows its screenshot
  const active = tabs.find((t) => t.active);
  const application = active?.application;
  const [showDocs, setShowDocs] = useState(false);
  const [docsRefresh, setDocsRefresh] = useState(0);
  useEffect(() => { if (showDocs) setDocsRefresh((n) => n + 1); }, [showDocs]);
  const queue = useData<{ items: { id: number; company: string }[] }>("/api/apply/queue", 0, 120_000);
  const applicationCompany = application ? queue.data?.items.find((q) => q.id === application.id)?.company ?? "" : "";
  useEffect(() => { if (application) setShowDocs(true); }, [application?.id]);
  const tpl = TEMPLATES.find((t) => t.id === template)?.text ?? "";
  const tplRef = useRef(tpl);
  tplRef.current = tpl;
  const providerRef = useRef(ai.provider);
  providerRef.current = ai.provider;
  const fillRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!desktop) return;
    desktop.tabs.list().then(setTabs);
    const offs = [
      desktop.on("tabs", setTabs),
      desktop.on("focus-url", () => setTimeout(() => { urlRef.current?.focus(); urlRef.current?.select(); }, 30)),
      desktop.on("capture-region", () => region()),
      desktop.on("capture-page", () => copyScreenshot()),
      desktop.on("capture-text", () => sendText(desktop!.capture.text(tplRef.current, providerRef.current))),
      desktop.on("autofill", () => fillRef.current()),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  useEffect(() => { if (!editing) setUrl(active?.url ?? ""); }, [active?.url, active?.id, editing]);
  useEffect(() => { localStorage.setItem("ws-template", template); }, [template]);
  // A blank tab starts with the cursor in the address bar.
  useEffect(() => { if (active?.blank) urlRef.current?.focus(); }, [active?.id, active?.blank]);

  async function sendText(p: Promise<{ ok: boolean; error?: string } | undefined>) {
    const r = await p;
    if (r?.ok) toast(`Added to ${assistantName(providerRef.current)}. Review it, then press Enter there.`);
    else toast(r?.error ?? "Something went wrong.", "bad");
  }
  async function region() {
    const s = await desktop!.capture.shot();
    if (s) setShot(s); else toast("Open a page in the browser first.", "bad");
  }
  async function runAutofill() {
    if (!active || active.blank || filling) return;
    setFilling(true);
    try {
      const report = await desktop!.apply.autofill();
      if (report.error) { toast(report.error, "bad"); return; }
      setAutofill({ tabId: active.id, report });
    } finally { setFilling(false); }
  }
  fillRef.current = runAutofill;
  function openQuick(link: string) {
    // Quick links replace the current tab, like a bookmark; with no tabs open they start one.
    if (active) desktop!.nav("go", link); else desktop!.tabs.create(link);
  }
  function newTab() {
    desktop!.tabs.create();
    setTimeout(() => urlRef.current?.focus(), 30);
  }

  if (!desktop) {
    return (
      <div className="page-head">
        <h1>Workspace</h1>
        <p className="sub">The browser and AI panel run in the College Dashboard desktop app. Start it with <code>bun run desktop</code>, or open the app from your Applications folder.</p>
      </div>
    );
  }

  const report = autofill && autofill.tabId === active?.id ? autofill.report : null;

  return (
    <div className="workspace">
      <TabStrip tabs={tabs} setTabs={setTabs} onNewTab={newTab} />
      <div className="navbar">
        <button className="icon-btn" disabled={!active?.canGoBack} onClick={() => desktop!.nav("back")} aria-label="Back" title="Back (⌘[)">‹</button>
        <button className="icon-btn" disabled={!active?.canGoForward} onClick={() => desktop!.nav("forward")} aria-label="Forward" title="Forward (⌘])">›</button>
        {active?.loading
          ? <button className="icon-btn" onClick={() => desktop!.nav("stop")} aria-label="Stop loading" title="Stop">×</button>
          : <button className="icon-btn" disabled={!active || active.blank} onClick={() => desktop!.nav("reload")} aria-label="Reload" title="Reload (⌘R)">↻</button>}
        <button className="icon-btn" disabled={!active || active.blank} onClick={() => desktop!.nav("external")} aria-label="Open in your regular browser"
          title="Open this page in your regular browser. Use it when a site's verification check (such as Cloudflare) fails here.">↗</button>
        <form className="grow" onSubmit={(e) => {
          e.preventDefault();
          if (!url.trim()) return;
          setEditing(false);
          desktop!.nav("go", toUrl(url));
          urlRef.current?.blur();
        }}>
          <input ref={urlRef} className="urlbar" value={url} placeholder="Search Google or type a URL" spellCheck={false} aria-label="Address and search bar"
            onFocus={(e) => { setEditing(true); e.target.select(); }}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => { if (e.key === "Escape") { setUrl(active?.url ?? ""); e.currentTarget.blur(); } }}
            onChange={(e) => setUrl(e.target.value)} />
        </form>
        <button className="primary" disabled={!active || active.blank || filling} onClick={runAutofill}
          title="Fill this page from your profile and approved answers (⌘⇧F). Never submits, and leaves passwords to you.">
          {filling ? "Filling…" : "Autofill"}
        </button>
        <button aria-pressed={showDocs} className={showDocs ? "on" : ""} onClick={() => setShowDocs(!showDocs)} title="Resumes and cover letters: drag one onto an upload box">Documents</button>
      </div>
      <div className="toolbar">
        <nav className="bookmarks" aria-label="Quick links">
          {QUICK.map((q) => <button key={q.label} className="bookmark" onClick={() => openQuick(q.url)}>{q.label}</button>)}
        </nav>
        <div className="toolbar-group" aria-label="Screenshot to clipboard">
          <span className="toolbar-label">Screenshot</span>
          <button onClick={region} title="Copy a region to the clipboard (⌘⇧S)">Region</button>
          <button onClick={() => copyScreenshot()} title="Copy the whole page to the clipboard (⌘⇧P)">Full page</button>
        </div>
        <div className="toolbar-group" aria-label={`Ask ${assistant}`}>
          <span className="toolbar-label">Ask {assistant}</span>
          <select value={template} onChange={(e) => setTemplate(e.target.value)} aria-label="Prompt">
            {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <button onClick={() => sendText(desktop!.capture.text(tpl, ai.provider))} title="Send the selected text, or the page text (⌘⇧E)">Send page text</button>
        </div>
      </div>
      {application && <div className="application-toolbar" role="status">
        <span className="grow"><b>{applicationCompany || "Application"}</b> · {application.note}</span>
        <a className="button small" href={`#/jobs?application=${application.id}&review=answers`}>Review answers</a>
        <DeleteApplicationButton label={applicationCompany || "this application"} onDelete={async () => {
          await send(`/api/apply/${application.id}`, undefined, "DELETE");
          await desktop!.apply.close(application.id);
        }} />
      </div>}
      {report && <AutofillResult key={`${active?.id}:${active?.url}`} report={report} onClose={() => setAutofill(null)} />}
      {showDocs && <div className="workspace-docs"><DocumentsList key={applicationCompany} refresh={docsRefresh} compact initialQuery={application ? applicationCompany : ""} /></div>}
      <div className="browser-slot" ref={slotRef}>
        {(!tabs.length || active?.blank) && (
          <div className="new-tab-page">
            <p className="meta">{tabs.length ? "Type a URL or search in the address bar." : "No tabs open."}</p>
            <div className="new-tab-links">
              {QUICK.map((q) => <button key={q.label} onClick={() => openQuick(q.url)}><span className="new-tab-mark" aria-hidden>{q.label[0]}</span>{q.label}</button>)}
            </div>
          </div>
        )}
        {shot && <RegionPicker shot={shot} onCancel={() => setShot(null)} onDone={(d) => { setShot(null); copyScreenshot(d); }} />}
      </div>
    </div>
  );
}
