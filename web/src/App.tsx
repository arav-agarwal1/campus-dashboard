import { Component, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccountInfo, ago, hoursLeft, post, reconnectUrl, useData } from "./api";
import { TEMPLATES, desktop, useSlot } from "./desktop";
import { RegionPicker, WorkspacePage, copyScreenshot } from "./workspace";
import { ToastHost, toast } from "./toast";
import { AiPage, CalendarPage, CoursesPage, InboxPage, JobsPage, SetupPage, TodayPage } from "./pages";
import { AiProvider, assistantName, useAi } from "./ai";
import { ApplyActivity } from "./activity";

const NAV = [
  { id: "today", label: "Today", icon: "◎" },
  { id: "jobs", label: "Jobs", icon: "◆" },
  { id: "courses", label: "Courses & study", icon: "❖" },
  { id: "calendar", label: "Calendar", icon: "▦" },
  { id: "inbox", label: "Inbox", icon: "✉" },
  { id: "workspace", label: "Browser", icon: "⧉" },
  { id: "ai", label: "AI", icon: "✦" },
  { id: "setup", label: "Setup", icon: "⚙" },
] as const;

type Status = {
  sync: { source: string; last_ok: string | null; last_error: string | null; last_run: string; items: number }[];
  accounts: string[];
  accountInfo: AccountInfo[];
  canvasConfigured: boolean;
  googleClient: boolean;
};

function useRoute() {
  const parse = () => {
    const [path, qs] = location.hash.replace(/^#\/?/, "").split("?");
    return { page: path === "study" ? "courses" : path || "today", params: new URLSearchParams(qs ?? "") };
  };
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

/** A crash in one page shows an error with a way out instead of a blank window. Resets on navigation (keyed by hash). */
class PageBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error("[page]", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="card page-error">
      <h2>This page hit an error</h2>
      <p className="meta">{this.state.error.message}</p>
      <div className="row gap"><button onClick={() => this.setState({ error: null })}>Try again</button><button onClick={() => location.reload()}>Reload app</button><a className="button" href="#/today">Go to Today</a></div>
    </div>;
  }
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  return (
    <div className="clock">
      <div className="clock-time">{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
      <div className="clock-date">{now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
    </div>
  );
}

function Dashboard() {
  const { page, params } = useRoute();
  const sidebar = useSidebar();
  const { pinned, setPinned, open } = sidebar;
  useLayoutEffect(() => { if (page !== "jobs") window.scrollTo(0, 0); }, [page]);
  const { ai, save: saveAi } = useAi();
  const [refresh, setRefresh] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const status = useData<Status>("/api/status", refresh, 30_000);
  const [assistantOpen, setAssistantOpen] = useState(() => !!desktop && localStorage.getItem("assistant-open") === "1");
  const assistantSlot = useSlot("assistant", assistantOpen);
  // Capture shortcuts while the Workspace page is not showing: act on the dashboard itself.
  const [dashShot, setDashShot] = useState<string | null>(null);
  const providerNow = useRef(ai.provider);
  providerNow.current = ai.provider;
  useEffect(() => {
    if (!desktop) return;
    const onWorkspace = () => location.hash.startsWith("#/workspace");
    const tpl = () => TEMPLATES.find((t) => t.id === (localStorage.getItem("ws-template") ?? "explain"))?.text ?? "";
    const offs = [
      desktop.on("capture-page", () => { if (!onWorkspace()) copyScreenshot(); }),
      desktop.on("capture-text", async () => {
        if (onWorkspace()) return;
        const r = await desktop!.capture.text(tpl(), providerNow.current);
        if (!r?.ok) toast(r?.error ?? "Couldn't read this page.", "bad");
      }),
      desktop.on("capture-region", async () => { if (!onWorkspace()) setDashShot(await desktop!.capture.shot()); }),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  useEffect(() => { localStorage.setItem("assistant-open", assistantOpen ? "1" : "0"); }, [assistantOpen]);
  useEffect(() => {
    if (!desktop) return;
    const offs = [
      desktop.on("go-workspace", (event) => {
        if (event?.application) setAssistantOpen(false);
        if (!location.hash.startsWith("#/workspace")) location.hash = "#/workspace";
      }),
      desktop.on("assistant-open", () => setAssistantOpen(true)),
      desktop.on("assistant-toggle", () => setAssistantOpen((o) => !o)),
      desktop.on("sidebar-toggle", () => setPinned((p) => !p)),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const errors = status.data?.sync.filter((s) => s.last_error) ?? [];
  const lastOk = status.data?.sync.map((s) => s.last_ok).filter(Boolean).sort().at(-1) ?? null;
  const needsSetup = status.data && (!status.data.canvasConfigured || !status.data.accounts.length);

  async function syncNow() {
    setSyncing(true);
    try { await post("/api/sync"); } finally { setSyncing(false); setRefresh((r) => r + 1); }
  }

  const Page = { today: TodayPage, workspace: WorkspacePage, calendar: CalendarPage, inbox: InboxPage, courses: CoursesPage, jobs: JobsPage, ai: AiPage, setup: SetupPage }[page] ?? TodayPage;

  return (
    <div className={`shell ${assistantOpen ? "with-assistant" : ""} ${pinned ? "nav-pinned" : "nav-rail"}`}>
      <aside className={`sidebar${open ? " open" : ""}`} aria-label="Main" {...sidebar.handlers}>
        <div className="brand">
          <img src="/icon.svg" alt="" />
          <span className="side-label">Dashboard</span>
          <button className="rail-toggle" onClick={() => setPinned(!pinned)} aria-pressed={pinned}
            aria-label={pinned ? "Collapse sidebar" : "Keep sidebar open"} title={`${pinned ? "Collapse" : "Keep open"} (⌘\\)`}>{pinned ? "«" : "»"}</button>
        </div>
        <nav>
          {NAV.map((n) => (
            <a key={n.id} href={`#/${n.id}`} className={page === n.id ? "active" : ""} aria-current={page === n.id ? "page" : undefined} title={pinned ? undefined : n.label}>
              <span className="nav-icon" aria-hidden>{n.icon}</span><span className="side-label">{n.label}</span>
              {n.id === "setup" && needsSetup && <span className="dot" title="Setup incomplete" />}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <ApplyActivity />
          <Clock />
          {desktop && <button className="side-btn" onClick={() => setAssistantOpen((o) => !o)} title={`${assistantOpen ? "Hide" : "Show"} ${assistantName(ai.provider)} (⌘J)`}>
            <span className="nav-icon" aria-hidden>✦</span><span className="side-label">{assistantOpen ? `Hide ${assistantName(ai.provider)}` : assistantName(ai.provider)} <span className="kbd">⌘J</span></span>
          </button>}
          <button className="side-btn" onClick={syncNow} disabled={syncing} title="Sync now">
            <span className={`nav-icon${syncing ? " spinning" : ""}`} aria-hidden>↻</span><span className="side-label">{syncing ? "Syncing…" : "Sync now"}</span>
          </button>
          <div className={`sync-state side-label ${errors.length ? "bad" : ""}`}>
            {errors.length ? <a href="#/setup">{errors.length} source{errors.length > 1 ? "s" : ""} failing</a> : `Synced ${ago(lastOk)}`}
          </div>
        </div>
      </aside>
      <main className={`main ${page === "workspace" ? "main-full" : ""}`}>
        {status.data?.accountInfo
          .filter((a) => a.needsReconnect || (hoursLeft(a) ?? Infinity) < 36)
          .map((a) => {
            const h = hoursLeft(a);
            const msg = a.needsReconnect || (h !== null && h <= 0)
              ? `Google sign-in for ${a.email} has expired, so mail, calendar and Drive have stopped syncing.`
              : `Google sign-in for ${a.email} expires ${h! < 12 ? "today" : "tomorrow"} (weekly while the app is in Testing).`;
            return <a key={a.email} className="banner" href={reconnectUrl(a.email)}>{msg} <b>Reconnect →</b></a>;
          })}
        <PageBoundary key={location.hash}><Page refresh={refresh} params={params} bump={() => setRefresh((r) => r + 1)} /></PageBoundary>
      </main>
      <ToastHost />
      {dashShot && (
        <div className="dash-region">
          <RegionPicker shot={dashShot} onCancel={() => setDashShot(null)} onDone={(d) => { setDashShot(null); copyScreenshot(d); }} />
        </div>
      )}
      {assistantOpen && (
        <aside className="assistant-col" aria-label="Assistant">
          <div className="assistant-head">
            <div className="provider-switch" aria-label="AI provider">
              {(["claude", "openai"] as const).map((provider) => <button key={provider} className={ai.provider === provider ? "on" : ""} onClick={() => saveAi({ provider })}>{assistantName(provider)}</button>)}
            </div>
            <button onClick={() => desktop?.assistant.home(ai.provider)} title="New chat">New</button>
            <button onClick={() => setAssistantOpen(false)} title="Hide (⌘J)">×</button>
          </div>
          <div className="assistant-slot" ref={assistantSlot}><div className="assistant-loading">Loading {assistantName(ai.provider)}… sign in here once.</div></div>
        </aside>
      )}
    </div>
  );
}

const FULL = 208; // expanded sidebar width; matches --sidebar in styles.css

/**
 * The left nav: a slim icon rail that opens as an overlay while hovered or focused, or pinned open.
 * Native browser and assistant views sit above all page content, so while the overlay is open the app
 * is told to start them to its right.
 */
function useSidebar() {
  const [pinned, setPinned] = useState(() => localStorage.getItem("sidebar-pinned") === "1");
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { localStorage.setItem("sidebar-pinned", pinned ? "1" : "0"); setOpen(false); }, [pinned]);
  useEffect(() => { desktop?.setOverlay(open && !pinned ? FULL : 0); }, [open, pinned]);
  useEffect(() => () => { clearTimeout(timer.current); desktop?.setOverlay(0); }, []);
  const show = (delay: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), delay); };
  const hide = () => { clearTimeout(timer.current); setOpen(false); };
  const handlers = pinned ? {} : {
    onMouseEnter: () => show(140), // a short pause so passing the mouse across the rail doesn't flash it open
    onMouseLeave: hide,
    onFocus: () => show(0),
    onBlur: (e: React.FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hide(); },
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Escape") { hide(); (document.activeElement as HTMLElement | null)?.blur(); } },
  };
  return { pinned, setPinned, open: open && !pinned, handlers };
}

export function App() {
  return <AiProvider><Dashboard /></AiProvider>;
}

