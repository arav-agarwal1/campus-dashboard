import { MAJOR_CITIES, matchesJobLocation } from "./job-location";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { assignmentPrompt, desktop, emailPrompt, openLink } from "./desktop";
import { openHandshakeSignIn } from "./handshake";
import { assistantName, useAi, type AiTask } from "./ai";
import { AccountInfo, ago, dayKey, dueTime, Email, Ev, fmtDue, fmtTime, hoursLeft, post, reconnectUrl, relDay, senderName, toDate, useData } from "./api";

type PageProps = { refresh: number; params: URLSearchParams; bump: () => void };

import { Card, Empty, ErrorLine, send } from "./ui";
import { ApplyButton, ApplyQueue, DeleteApplicationButton, JobDetail, JobSearchButton, JobSearchProgress, StatusSuggestions } from "./apply";
import type { DetailJob } from "./apply";
import { ApplicationProfilePage } from "./application-profile";
import { ProfileMemory } from "./profile-memory";
import { DocumentsCard } from "./documents";
import { askToNotify } from "./activity";
import { applicationLink, courseLink, inboxLink, trackerKey, trackerLink } from "./links";
import { DEFAULT_GRADUATION, type Focus, type JobFit } from "../../server/apply/job-fit";
import type { CourseStudy, StudyResource } from "../../server/course-workspace";
import type { JobAction } from "../../server/today-actions";
import { StudyPanel, lastStudyCourse } from "./study";

/** Handshake sign-in. Reading jobs happens from the Jobs page; this only opens the sign-in. */
function HandshakeCard() {
  return (
    <Card title="Handshake" extra={<button className="button primary" onClick={openHandshakeSignIn}>Open Handshake sign-in</button>}>
      <Empty>Sign in once in the app's browser (your school's single sign-on); the session usually lasts a couple of weeks. Jobs are read from the Jobs page, using that session read-only. The dashboard stores no password.</Empty>
    </Card>
  );
}

function Assignment({ e, onToggle, href, onStudy }: { e: Ev; onToggle: () => void; href?: string; onStudy?: () => void }) {
  const { ai } = useAi();
  const overdue = !e.done && dueTime(e) < Date.now();
  return (
    <li id={`assignment:${e.id}`} tabIndex={-1} className={`assignment ${e.done ? "done" : ""} ${overdue ? "overdue" : ""}`}>
      <button className="check" onClick={onToggle} aria-label={e.done ? "Mark not done" : "Mark done"}>{e.done ? "✓" : ""}</button>
      <div className="grow">
        {href ? <a href={href} className="title">{e.title}</a> : onStudy && e.url
          ? <button className="link title assignment-link" onClick={onStudy}>{e.title}</button>
          : e.url ? <a href={e.url} target="_blank" rel="noreferrer" className="title">{e.title}</a> : <span className="title">{e.title}</span>}
        <div className="meta">{e.course && <span className="chip course">{e.course}</span>}<span>{fmtDue(e)}</span></div>
      </div>
      {desktop && !e.done && (
        <button className="mini" title={`Open in the workspace with ${assistantName(ai.provider)}`}
          onClick={() => { if (onStudy && e.url) onStudy(); else if (e.url) openLink(e.url); desktop!.assistant.compose(assignmentPrompt(e), ai.provider); }}>Work on it</button>
      )}
    </li>
  );
}

function EventRow({ e }: { e: Ev }) {
  return (
    <li className="event">
      <span className="time">{fmtTime(e)}</span>
      <div className="grow">
        <a href={e.url ?? "#"} target="_blank" rel="noreferrer" className="title">{e.title}</a>
        <div className="meta">{e.calendar}{e.location ? ` · ${e.location}` : ""}</div>
      </div>
    </li>
  );
}

function MailRow({ m, href = inboxLink(m.id) }: { m: Email; href?: string }) {
  const { ai } = useAi();
  const [busy, setBusy] = useState(false);
  async function draft(ev: React.MouseEvent) {
    ev.preventDefault(); ev.stopPropagation();
    setBusy(true);
    try {
      const r = await fetch(`/api/email/${encodeURIComponent(m.id)}/body`);
      const b = await r.json();
      const full = r.ok ? b : { from: m.from_addr, subject: m.subject, date: m.date, account: m.account, body: `${m.snippet}\n[Only a preview was available: ${b.error}]` };
      const res = await desktop!.assistant.compose(emailPrompt(full), ai.provider);
      if (res && !res.ok) alert(res.error);
    } finally { setBusy(false); }
  }
  return (
    <li className={`mail ${m.unread ? "unread" : ""}`}>
      <div className="mail-top">
        <span className="from">{senderName(m.from_addr)}</span>
        {/\.edu$/i.test(m.account) && <span className="chip school">School</span>}{/@(outlook|hotmail|live)\./i.test(m.account) && <span className="chip">Outlook</span>}
        <span className={`chip tag-${m.tag.replace(" ", "")}`}>{m.tag}</span><span className="when">{ago(m.date)}</span>
        {desktop && <button className="mini" onClick={draft} disabled={busy}>{busy ? "Preparing…" : "Draft reply"}</button>}
        <MuteControl from={m.from_addr} />
      </div>
      <a href={href}><div className="subject">{m.subject}</div><div className="snippet">{m.snippet}</div></a>
    </li>
  );
}

async function toggleDone(id: string, bump: () => void) {
  await post(`/api/done/${encodeURIComponent(id)}`);
  bump();
}

// ---------- Today ----------
type Today = { agenda: Ev[]; due: Ev[]; mail: Email[]; jobActions: JobAction[] };
const JOB_ACTIONS: Record<JobAction["kind"], string> = {
  resume: "Finish application", retry: "Retry application", review_draft: "Review draft",
  interview: "Prepare for interview", offer: "Review offer", follow_up: "Follow up", no_reply: "No reply",
};

export function TodayPage({ refresh, bump }: PageProps) {
  const { data, error } = useData<Today>("/api/today", refresh);
  const status = useData<{ accounts: string[]; canvasConfigured: boolean }>("/api/status", refresh);
  const health = useData<{ problems: { source: string; label: string; problem: string }[] }>("/api/sync-health", refresh);
  const today = dayKey(new Date());
  const agendaToday = data?.agenda.filter((e) => dayKey(toDate(e.start)) <= today) ?? [];
  const agendaTomorrow = data?.agenda.filter((e) => dayKey(toDate(e.start)) > today) ?? [];
  const openDue = data?.due ?? [];
  const overdue = openDue.filter((e) => dueTime(e) < Date.now());
  const upcoming = openDue.filter((e) => dueTime(e) >= Date.now());
  const lastCourse = lastStudyCourse();
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";

  return (
    <>
      <div className="page-head row">
        <div>
          <h1>{greeting}</h1>
          <p className="sub">
            {overdue.length} overdue · {upcoming.length} due soon · {agendaToday.length} events today · {data?.mail.length ?? 0} priority emails
          </p>
        </div>
        {lastCourse && <a className="button" href={courseLink(lastCourse)}>Resume studying {lastCourse}</a>}
      </div>
      <ErrorLine error={error} />
      {!!health.data?.problems.length && <a className="banner warn" href="#/setup">
        Sync problem: {health.data.problems.map((p) => `${p.label}: ${p.problem}`).join(" · ")}. Open Setup →
      </a>}
      {status.data && (!status.data.canvasConfigured || !status.data.accounts.length) && (
        <a className="banner" href="#/setup">Setup isn't finished: {!status.data.canvasConfigured && "Canvas feed"}{!status.data.canvasConfigured && !status.data.accounts.length && " and "}{!status.data.accounts.length && "Google accounts"} not connected yet. Open Setup →</a>
      )}
      <div className="grid today">
        <Card title="Assignments" extra={<a href="#/courses" className="more">All courses →</a>}>
          {!openDue.length && <Empty>{status.data?.canvasConfigured ? "No overdue assignments or deadlines this week." : "Connect the Canvas feed to see due dates."}</Empty>}
          {[{ label: "Overdue", items: overdue }, { label: "Due soon", items: upcoming }].map(({ label, items }) => items.length > 0 && (
            <section key={label}>
              <h3 className="day-label">{label}</h3>
              <ul className="list">{items.map((e) => <Assignment key={e.id} e={e} href={courseLink(e.course, e.id)} onToggle={() => toggleDone(e.id, bump)} />)}</ul>
            </section>
          ))}
        </Card>
        <Card title="Applications and recruiting" extra={<>
          {!!data?.jobActions.some((j) => j.kind === "follow_up") && <button className="small" onClick={async () => {
            await send("/api/today/dismiss", { keys: data!.jobActions.filter((j) => j.kind === "follow_up").map((j) => j.key) });
            bump();
          }}>Clear follow-ups</button>} <a href="#/jobs" className="more">Jobs →</a></>}>
          {!data?.jobActions.length ? <Empty>No job actions waiting.</Empty> : (
            <ul className="list">{(() => {
              const stale = data.jobActions.filter((j) => j.kind === "no_reply");
              if (!stale.length) return null;
              return <li className="job-action no-reply">
                <div className="grow"><div className="title">{stale.length} applications with no reply in 5+ weeks</div>
                  <div className="meta">{stale.slice(0, 4).map((j) => j.company).join(", ")}{stale.length > 4 ? ` and ${stale.length - 4} more` : ""}. Close them out or send a follow-up.</div></div>
                <a className="button" href="#/jobs?stale=1">Review</a>
                <button className="small" onClick={async () => {
                  if (!confirm(`Mark ${stale.length} applications as "ghosted" (no response)? They move to Closed, and a later reply still updates them.`)) return;
                  await send("/api/apply/tracker/bulk-status", { targets: stale.map((j) => j.tracker), status: "ghosted", note: "No reply after 5+ weeks; marked ghosted." });
                  bump();
                }}>Mark all ghosted</button>
              </li>;
            })()}{data.jobActions.filter((j) => j.kind !== "no_reply").map((j) => {
              const href = j.applicationId != null ? applicationLink(j.applicationId) : j.tracker ? trackerLink(j.tracker) : "#/jobs";
              return <li key={href} className="job-action">
                <div className="grow"><div className="title">{j.company}</div><div className="meta">{j.role} · {relDay(j.date)}</div></div>
                <a href={href} className="button">{JOB_ACTIONS[j.kind]}</a>
                <button className="small icon" title="Dismiss" aria-label={`Dismiss ${JOB_ACTIONS[j.kind]} for ${j.company}`} onClick={async () => { await send("/api/today/dismiss", { keys: [j.key] }); bump(); }}>✕</button>
              </li>;
            })}</ul>
          )}
        </Card>
        <Card title="Agenda" extra={<a href="#/calendar" className="more">Week →</a>}>
          {!agendaToday.length && !agendaTomorrow.length ? <Empty>{status.data?.accounts.length ? "Nothing on the calendar." : "Connect Google to see your calendar."}</Empty> : (
            <>
              <h3 className="day-label">Today</h3>
              {agendaToday.length ? <ul className="list">{agendaToday.map((e) => <EventRow key={e.id} e={e} />)}</ul> : <Empty>Free day.</Empty>}
              {!!agendaTomorrow.length && <><h3 className="day-label">Tomorrow</h3><ul className="list">{agendaTomorrow.map((e) => <EventRow key={e.id} e={e} />)}</ul></>}
            </>
          )}
        </Card>
        <Card title="Mail that needs you" extra={<a href="#/inbox" className="more">Inbox →</a>}>
          {!data?.mail.length ? <Empty>{status.data?.accounts.length ? "Inbox zero on what matters." : "Connect Gmail to see mail."}</Empty> : (
            <ul className="list">{data.mail.map((m) => <MailRow key={m.id} m={m} />)}</ul>
          )}
        </Card>
      </div>
    </>
  );
}

// ---------- Calendar ----------
export function CalendarPage({ refresh }: PageProps) {
  const [offset, setOffset] = useState(0);
  const start = useMemo(() => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7); // Monday
    return d;
  }, [offset]);
  const end = new Date(start.getTime() + 7 * 86400_000);
  const { data, error } = useData<Ev[]>(`/api/events?from=${start.toISOString()}&to=${end.toISOString()}`, refresh);
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400_000));
  const todayKey = dayKey(new Date());

  return (
    <>
      <div className="page-head row">
        <h1>{start.toLocaleDateString([], { month: "long", day: "numeric" })} – {new Date(end.getTime() - 1).toLocaleDateString([], { month: "long", day: "numeric" })}</h1>
        <div className="btn-group">
          <button onClick={() => setOffset(offset - 1)}>‹</button>
          <button onClick={() => setOffset(0)}>This week</button>
          <button onClick={() => setOffset(offset + 1)}>›</button>
        </div>
      </div>
      <ErrorLine error={error} />
      <div className="week">
        {days.map((d) => {
          const k = dayKey(d);
          const evs = (data ?? []).filter((e) => (e.all_day ? e.start.slice(0, 10) === k || (e.start.slice(0, 10) <= k && (e.end ?? "").slice(0, 10) > k) : dayKey(toDate(e.start)) === k));
          return (
            <div key={k} className={`day ${k === todayKey ? "is-today" : ""}`}>
              <div className="day-head"><span>{d.toLocaleDateString([], { weekday: "short" })}</span><b>{d.getDate()}</b></div>
              {evs.map((e) => (
                <a key={e.id} href={e.url ?? "#"} target="_blank" rel="noreferrer" className={`wk-ev ${e.kind} ${e.done ? "done" : ""}`}>
                  <span className="wk-time">{e.kind === "assignment" ? "Due" : fmtTime(e)}</span>
                  <span className="wk-title">{e.title}</span>
                  {e.course && <span className="wk-cal">{e.course}</span>}
                  {!e.course && <span className="wk-cal">{e.calendar}</span>}
                </a>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------- Inbox ----------
function senderAddress(from: string | null | undefined) {
  const f = String(from ?? "").trim();
  return (f.match(/<([^>]+)>/)?.[1] ?? f).trim().toLowerCase();
}

function MuteControl({ from, variant = "row" }: { from: string | null | undefined; variant?: "row" | "message" }) {
  const addr = senderAddress(from);
  const domain = addr.includes("@") ? addr.slice(addr.lastIndexOf("@")) : "";
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!addr) return null;
  const run = async (path: string, key: string, after: string | null) => {
    setErr(null);
    try { await send(path, { address: key }); setMuted(after); setOpen(false); } catch (e) { setErr((e as Error).message); }
  };
  if (muted) return <span className="mute-done">Muted {muted === addr ? "" : `${muted} `}· <button type="button" className="linklike" onClick={() => run("/api/mail/unmute", muted, null)}>Undo</button></span>;
  return <span className={`mute-ctl ${variant}`}>
    <button type="button" className={variant === "row" ? "mini mute-trigger" : "small"} aria-haspopup="menu" aria-expanded={open}
      title="Mute this sender" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setOpen(!open); }}>{variant === "row" ? "⋯" : "Mute sender"}</button>
    {open && <span className="mute-menu" role="menu">
      <button type="button" role="menuitem" onClick={() => run("/api/mail/mute", addr, addr)}>Mute sender</button>
      {domain && <button type="button" role="menuitem" onClick={() => run("/api/mail/mute", domain, domain)}>Mute all from {domain.slice(1)}</button>}
    </span>}
    {err && <span className="meta"> {err}</span>}
  </span>;
}

function MutedSenders() {
  const { data, error, reload } = useData<{ address: string; at: string }[]>("/api/mail/muted", 0);
  const unmute = async (address: string) => { await send("/api/mail/unmute", { address }); reload(); };
  return <details className="muted-senders" onToggle={(ev) => { if ((ev.currentTarget as HTMLDetailsElement).open) reload(); }}>
    <summary>Muted senders{data?.length ? ` (${data.length})` : ""}</summary>
    <ErrorLine error={error} />
    {data && !data.length && <p className="meta">Nothing muted. Muting only hides mail here; your mailboxes are untouched.</p>}
    <ul className="list">{data?.map((r) => <li key={r.address} className="row gap"><span className="grow">{r.address.startsWith("@") ? `All from ${r.address.slice(1)}` : r.address}</span><button className="mini" onClick={() => unmute(r.address)}>Unmute</button></li>)}</ul>
  </details>;
}

function InboxMessage({ id, back }: { id: string; back: string }) {
  const url = `/api/email/${encodeURIComponent(id)}`;
  const message = useData<Email & { application: { company: string; role: string; source: string; date: string; applicationId: number | null } | null }>(url, 0);
  const body = useData<{ body: string; html?: string; note?: string }>(`${url}/body?full=1`, 0);
  const [plain, setPlain] = useState(false);
  const m = message.data;
  const html = body.data?.html;
  return <Card title={m?.subject || "Message"} className="inbox-message" extra={<a className="more" href={back}>Back to results</a>}>
    <ErrorLine error={message.error} />
    {m && <>
      <p className="meta">{m.from_addr} · {new Date(m.date).toLocaleString()} · {m.account}</p>
      <div className="row gap">
        {m.url && <button className="small" onClick={() => openLink(m.url)}>Open in mail</button>}
        <MuteControl from={m.from_addr} variant="message" />
        {html && <button className="small" onClick={() => setPlain(!plain)}>{plain ? "Show formatted" : "Show plain text"}</button>}
        {m.application && <a className="button" href={m.application.applicationId == null ? trackerLink(m.application) : applicationLink(m.application.applicationId)}>
          Application · {m.application.company} · {m.application.role}
        </a>}
      </div>
      {body.error && <p className="meta mail-note">Couldn't load the full message; showing the synced preview.</p>}
      {body.data?.note && <p className="meta mail-note">{body.data.note}</p>}
      {html && !plain
        ? <iframe className="mail-frame" title="Message" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={html}
            onLoad={(ev) => {
              const f = ev.currentTarget;
              try { const h = f.contentDocument?.documentElement.scrollHeight; if (h) f.style.height = `${Math.min(Math.max(h + 8, 200), 6000)}px`; } catch { /* keep default height */ }
            }} />
        : <div className="email-body">{body.data?.body || m.snippet || (!body.error ? "Loading…" : "(No preview text available.)")}</div>}
    </>}
  </Card>;
}

function inboxHref(params: URLSearchParams, changes: Record<string, string>) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next.size ? `#/inbox?${next}` : "#/inbox";
}

export function InboxPage({ refresh, params }: PageProps) {
  const messageId = params.get("message");
  if (messageId) return <InboxMessage key={messageId} id={messageId} back={inboxHref(params, { message: "" })} />;
  return <InboxList refresh={refresh} params={params} />;
}

function InboxList({ refresh, params }: { refresh: number; params: URLSearchParams }) {
  const tag = params.get("tag") ?? "all";
  const query = params.get("q") ?? "";
  const unread = params.get("unread") === "1";
  const account = params.get("account") ?? "";
  const [search, setSearch] = useState(query);
  useEffect(() => { setSearch(query); }, [query]);
  const [showNews, setShowNews] = useState(false);
  const request = new URLSearchParams({ tag, q: query, unread: unread ? "1" : "", account, news: showNews ? "1" : "" });
  const { data, error } = useData<{ emails: Email[]; accounts: string[]; hiddenNews: number; counts: { tag: string; n: number; unread: number }[] }>(`/api/emails?${request}`, refresh);
  const newsCount = data?.counts.find((c) => c.tag === "news")?.n ?? 0;
  const total = (data?.counts.reduce((sum, count) => sum + count.n, 0) ?? 0) - (showNews ? 0 : newsCount);
  const navigate = (changes: Record<string, string>) => { location.hash = inboxHref(params, changes); };
  return (
    <>
      <div className="page-head"><h1>Inbox</h1></div>
      <div className="inbox-controls">
        <form className="row gap" role="search" onSubmit={(event) => { event.preventDefault(); navigate({ q: search.trim() }); }}>
          <input type="search" aria-label="Search synced email" placeholder="Sender, subject, or preview" maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} />
          <button>Search</button>
          {query && <button type="button" onClick={() => navigate({ q: "" })}>Clear</button>}
        </form>
        <label className="toggle"><input type="checkbox" checked={unread} onChange={(event) => navigate({ unread: event.target.checked ? "1" : "" })} /> Unread only</label>
        <label>Account <select value={account} onChange={(event) => navigate({ account: event.target.value })}>
          <option value="">All accounts</option>{data?.accounts.map((email) => <option key={email}>{email}</option>)}
        </select></label>
      </div>
      <div className="chips">
        <a href={inboxHref(params, { tag: "" })} className={`chip big ${tag === "all" ? "on" : ""}`}>All {total}</a>
        {data?.counts.map((c) => (
          <a key={c.tag} href={inboxHref(params, { tag: c.tag })} className={`chip big ${tag === c.tag ? "on" : ""}`}>{c.tag} {c.n}{c.unread ? <b> · {c.unread} new</b> : null}</a>
        ))}
      </div>
      <ErrorLine error={error} />
      <Card title={tag === "all" ? "All mail" : tag}>
        {data && !data.emails.length ? <Empty>{query || unread || account || tag !== "all" ? "No messages match these filters." : "No synced mail yet. Check Setup."}</Empty>
          : <ul className="list">{data?.emails.map((m) => <MailRow key={m.id} m={m} href={inboxHref(params, { message: m.id })} />)}</ul>}
        {tag === "all" && !showNews && !!data?.hiddenNews && <p className="news-collapsed meta">{data.hiddenNews} newsletter{data.hiddenNews === 1 ? "" : "s"} hidden · <button type="button" className="linklike" onClick={() => setShowNews(true)}>Show</button></p>}
        {tag === "all" && showNews && newsCount > 0 && <p className="news-collapsed meta">Showing newsletters · <button type="button" className="linklike" onClick={() => setShowNews(false)}>Hide</button></p>}
      </Card>
      <MutedSenders />
    </>
  );
}

const kind = (m: string) => m.includes("folder") ? "Folder" : m.includes("document") || m.includes("word") ? "Doc" : m.includes("presentation") ? "Slides" : m.includes("spreadsheet") ? "Sheet" : m.includes("pdf") ? "PDF" : "File";

function CanvasFeedForm({ onSaved }: { onSaved: () => void }) {
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/setup/canvas-feed", { method: "POST", headers: { "x-dashboard": "1", "content-type": "application/json" }, body: JSON.stringify({ url }) });
      const j = await r.json();
      setMsg(j.ok ? `Saved. ${j.items} Canvas items synced.` : j.error ?? "Couldn't save.");
      if (j.ok) { setUrl(""); onSaved(); }
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="inline-form">
      <input type="password" placeholder="Paste the Canvas Calendar Feed link" value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" />
      <button className="primary" disabled={!url || busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      <button onClick={() => openLink(`${__SITE__.canvasUrl}/calendar`)}>Open Canvas Calendar</button>
      {msg && <div className="meta">{msg}</div>}
    </div>
  );
}

// ---------- Courses ----------
type BankFile = { id: string; name: string; mime: string; url: string; folder: string; folder_url: string };
type DriveFile = { id: string; name: string; mime: string; url: string; modified: string; course: string | null };
type Course = { code: string; items: Ev[]; files: DriveFile[]; bank: BankFile[]; study: CourseStudy };

export function CoursesPage({ refresh, bump, params }: PageProps) {
  const { data, error, reload } = useData<Course[]>("/api/courses", refresh);
  const requested = params.get("course");
  const assignment = params.get("assignment");
  const selected = data?.find((course) => course.code === requested || (assignment && course.items.some((item) => item.id === assignment)));
  if (selected) return <CourseWorkspace key={selected.code} course={selected} assignment={assignment} bump={bump} reload={reload} />;
  if (data && assignment) return <StandaloneAssignment key={assignment} id={assignment} refresh={refresh} bump={bump} />;
  return <>
    <div className="page-head"><h1>Courses & study</h1></div>
    <ErrorLine error={error} />
    {requested && data && <p className="meta">That course is outside the current term.</p>}
    {data && !data.length && <Empty>Add your Canvas feed in Setup to see your courses.</Empty>}
    <div className="grid courses">
      {data?.map((course) => {
        const open = course.items.filter((event) => event.kind === "assignment" && !event.done);
        const overdue = open.filter((event) => dueTime(event) < Date.now()).length;
        return <Card key={course.code} title={course.code} extra={<a className="more" href={courseLink(course.code)}>Open course →</a>}>
          <p className="meta">{open.length} open{overdue ? ` · ${overdue} overdue` : ""} · {course.bank.length + course.files.length} study files</p>
          {course.study.resource && <p className="meta">Last studied · {course.study.resource.title}</p>}
        </Card>;
      })}
    </div>
    <details className="other-study-files"><summary>Recent Drive files</summary><RecentStudyFiles refresh={refresh} /></details>
  </>;
}

function StandaloneAssignment({ id, refresh, bump }: { id: string; refresh: number; bump: () => void }) {
  const { data, error } = useData<Ev>(`/api/assignment/${encodeURIComponent(id)}`, refresh);
  return <Card title="Assignment" extra={<a href="#/courses" className="more">All courses →</a>}>
    <ErrorLine error={error} />
    {data && <ul className="list"><Assignment e={data} onToggle={() => toggleDone(data.id, bump)} /></ul>}
  </Card>;
}

function CourseWorkspace({ course, assignment, bump, reload }: { course: Course; assignment: string | null; bump: () => void; reload: () => void }) {
  const [showCompleted, setShowCompleted] = useState(false);
  const [study, setStudy] = useState(course.study);
  const [studyError, setStudyError] = useState<string | null>(null);
  const items = course.items.filter((event) => event.kind === "assignment");
  const overdue = items.filter((event) => !event.done && dueTime(event) < Date.now());
  const upcoming = items.filter((event) => !event.done && dueTime(event) >= Date.now());
  const completed = items.filter((event) => event.done);
  const events = course.items.filter((event) => event.kind === "event" && toDate(event.start).getTime() >= Date.now());
  const studyPath = `/api/courses/${encodeURIComponent(course.code)}/study`;

  useEffect(() => {
    if (!assignment) return;
    const row = document.getElementById(`assignment:${assignment}`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [assignment, course.code]);

  async function start(resource: StudyResource, open = true) {
    if (open && resource.url) openLink(resource.url);
    setStudyError(null);
    try {
      const updated = await send<CourseStudy>(studyPath, { kind: resource.kind, id: resource.id }, "PUT");
      setStudy((current) => ({ ...current, resource: updated.resource, studiedAt: updated.studiedAt }));
      reload();
    } catch (error) { setStudyError((error as Error).message); }
  }

  const materials = [
    ...course.bank.map(({ id, name, url }) => ({ id, name, url, kind: "bank" as const })),
    ...course.files.map(({ id, name, url }) => ({ id, name, url, kind: "drive" as const })),
  ];
  const groups = [
    { title: "Overdue", items: overdue },
    { title: "Upcoming", items: upcoming },
    { title: "Completed", items: showCompleted ? completed : completed.filter((item) => item.id === assignment) },
  ];

  return <div className="course-workspace">
    <div className="page-head row">
      <div><h1>{course.code}</h1><p className="sub">{overdue.length} overdue · {upcoming.length} upcoming</p></div>
      <a className="button" href="#/courses">All courses</a>
    </div>
    <ErrorLine error={studyError} />
    <div className="grid two">
      <Card title="Assignments" extra={<label className="toggle"><input type="checkbox" checked={showCompleted} onChange={(event) => setShowCompleted(event.target.checked)} /> Show completed</label>}>
        {groups.every((group) => !group.items.length) && <Empty>No open assignments.</Empty>}
        {groups.map((group) => group.items.length > 0 && <section key={group.title}>
          <h3 className="day-label">{group.title}</h3>
          <ul className="list">{group.items.map((event) => <Assignment key={event.id} e={event} onToggle={() => toggleDone(event.id, bump)} onStudy={() => {
            void start({ kind: "assignment", id: event.id, title: event.title, url: event.url });
          }} />)}</ul>
        </section>)}
        {events.length > 0 && <section><h3 className="day-label">Class events</h3><ul className="list">{events.map((event) => <EventRow key={event.id} e={event} />)}</ul></section>}
      </Card>
      <Card title="Study session" className="profile-memory">
        {study.resource ? <div className="study-resume">
          <div><b>{study.resource.title}</b><div className="meta">Last opened {ago(study.studiedAt)}</div></div>
          {study.resource.url && <button className="small primary" onClick={() => start(study.resource!)}>Resume</button>}
        </div> : <Empty>Open an assignment or study file to resume it later.</Empty>}
      </Card>
    </div>
    <StudyPanel courseCode={course.code} initialNotes={course.study.notes} materials={materials}
      saveNotes={async (notes) => { await send<CourseStudy>(studyPath, { notes }, "PUT"); }}
      selectMaterial={(file, open) => { void start({ id: file.id, kind: file.kind, title: file.name, url: file.url }, open); }} />
  </div>;
}

// ---------- Jobs ----------
type JobDetails = { location: string | null; pay: string | null; description: string | null; rank_note: string | null };
type App = JobDetails & { company: string; role: string; status: string; column: string; fit_score: number | null; fit_rating: string; channel: string; last_update: string; source: string; notes: string; date: string };
type CompanySize = "startup" | "growth" | "large" | "enterprise";
/** Plain names for feed ids, so the Source filter reads as places a person knows. */
function workplaceOf(r: { workplace?: string | null; location?: string | null }) {
  const text = `${r.workplace ?? ""} ${r.location ?? ""}`.toLowerCase();
  return /remote/.test(text) ? "remote" : /hybrid/.test(text) ? "hybrid" : /on-?site|in-?office/.test(text) ? "onsite" : "unknown";
}
function sourceLabel(id: string) {
  const fixed: Record<string, string> = { "yc-startup-jobs": "Y Combinator list", "startup-internships-2027": "Startup internships list", "simplify-summer-2027": "Simplify",
    "vanshb03-summer-2027": "Vansh's list", "speedyapply-ai-2027": "SpeedyApply AI", "speedyapply-swe-2027": "SpeedyApply SWE", "handshake": "Handshake", "linkedin": "LinkedIn", "linkedin-search": "LinkedIn search", "freehire-search": "FreeHire search", "websearch-fallback": "Web search" };
  if (fixed[id]) return fixed[id];
  const jobright = id.match(/^jobright-(.+)$/);
  if (jobright) return `Jobright · ${jobright[1]!.replace(/-/g, " ")}`;
  const board = id.match(/^(?:greenhouse|lever|ashby)-(.+)$/);
  return board ? `Company board · ${board[1]}` : id;
}
const SIZE_LABEL: Record<CompanySize, string> = { startup: "Startup", growth: "Growth stage", large: "Large", enterprise: "Enterprise" };
type Ranked = JobDetails & { is_new?: boolean; company_size?: CompanySize | null; status: string; rank_method?: string | null; key: string; title: string; company: string; url: string; rank_score: number | null; rank_verdict: string | null; first_seen: string; posted: string | null; age: number; ai_engineering: boolean; leetcode?: boolean; screened?: boolean; ai_title?: boolean; terms?: string[]; workplace?: string | null; locations?: string[]; sources?: string[]; pay?: string | null; fit: JobFit;
  base_score?: number | null; learned?: { delta: number; reasons: string[] } | null; pay_hourly?: string | null };
const FOCUS: Record<Focus, string> = {
  ai_engineering: "AI engineering", ai_solutions: "AI solutions & enablement", data: "Data & analytics", sports: "Sports",
  fintech: "Fintech", product: "Product & strategy", consulting: "Consulting", vision: "Computer vision & document AI",
  software: "Software & technology", co_op: "Co-op",
};
const FIT_LABEL = { matches: "Matches", conflict: "Conflict", unknown: "Needs review", not_applicable: "No co-op listed" };

const RANK_METHOD: Record<string, string> = { rules: "Keyword match", title: "Title match", ai: "AI fit", draft: "Drafter's fit" };

function FitDetails({ job }: { job: Ranked }) {
  const id = useId();
  return <>
    <button className="small" popoverTarget={id}>Fit details</button>
    <div id={id} popover="auto" className="job-preview job-fit" role="region" aria-label="Job fit details">
      <strong>{RANK_METHOD[job.rank_method ?? ""] ?? "Ranking"} · {job.rank_score == null ? (job.status === "needs_review" ? "Needs posting text" : "Unranked") : `${job.rank_score}/100`}{job.rank_verdict ? ` · ${job.rank_verdict}` : ""}</strong>
      {job.rank_note && <p>{job.rank_note}</p>}
      {job.learned && <p className="meta">{job.learned.delta > 0 ? "+" : ""}{job.learned.delta} from what you apply to and remove (base {job.base_score}): {job.learned.reasons.join("; ")}.</p>}
      {job.pay_hourly && <p className="meta">Pay · {job.pay_hourly}{job.pay && job.pay !== job.pay_hourly ? ` (“${job.pay}”)` : ""}</p>}
      {([{ title: "Graduation", check: job.fit.graduation }, { title: "Co-op availability", check: job.fit.coOp }]).map(({ title, check }) => <section key={title}>
        <strong>{title} · {FIT_LABEL[check.state]}</strong>
        <div className="meta">{check.detail}</div>
        {check.profile && <div className="meta">Your profile · {check.profile}</div>}
        {check.posting && <div className="meta">Posting · “{check.posting}”</div>}
      </section>)}
    </div>
  </>;
}

const COLUMNS = ["Ready to submit", "Submitted", "Interviewing", "Offer", "Closed"];

function TrackerNextAction({ item, onChange }: { item: App; onChange: () => void }) {
  const { ai } = useAi();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const isDraft = item.status === "drafted" || item.status === "held";
  const prompt = item.status === "interview"
    ? `Help me prepare for my ${item.role} interview at ${item.company}. Use the posting and my notes below. Suggest likely questions, then run a mock interview one question at a time.`
    : item.status === "applied"
      ? `Draft a short follow-up email about my ${item.role} application at ${item.company}. Use only the notes provided. Leave the recipient as a placeholder when unknown.`
      : item.status === "offer"
        ? `Help me review the ${item.role} offer from ${item.company}. Use my notes, identify unanswered questions, and prepare a short list of what I should clarify.`
        : "";
  const prepare = async () => {
    setBusy(true);
    setMessage("");
    try {
      if (isDraft) {
        const result = await send<{ id: number; url: string }>("/api/apply/import-one", {
          company: item.company, role: item.role, source: item.source, date: item.date, prepare: false,
        });
        onChange();
        if (desktop) {
          const opened = await desktop.apply.open(result.id);
          if (opened && !opened.ok) throw new Error(opened.error ?? "Could not open this application.");
        } else location.hash = applicationLink(result.id);
        return;
      }
      const text = `${prompt}\n\nPosting: ${item.source || "Unavailable"}\n\nMy notes:\n${item.notes || "None"}`;
      if (desktop) {
        const result = await desktop.assistant.compose(text, ai.provider);
        if (!result?.ok) throw new Error(result?.error ?? "Assistant is unavailable.");
        setMessage("Draft prompt added to the assistant.");
      } else {
        await navigator.clipboard.writeText(text);
        setMessage("Prompt copied.");
      }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  };
  if (!isDraft && !prompt) return null;
  return <div className="tracker-next" onClick={(event) => event.stopPropagation()}>
    <button className="small" disabled={busy} onClick={prepare}>
      {busy ? "Opening…" : isDraft ? "Continue application" : item.status === "interview" ? "Prepare for interview" : item.status === "offer" ? "Review offer" : "Draft follow-up"}
    </button>
    {item.status === "applied" && !/\bfollow[- ]up sent\b/i.test(item.notes) && <button className="small" disabled={busy} onClick={async () => {
      setBusy(true);
      setMessage("");
      try {
        await send("/api/apply/tracker/followed-up", { company: item.company, role: item.role, source: item.source, date: item.date });
        onChange();
        setMessage("Follow-up recorded.");
      } catch (error) { setMessage((error as Error).message); }
      finally { setBusy(false); }
    }}>Mark follow-up sent</button>}
    {message && <span className="meta" role="status">{message}</span>}
  </div>;
}

const TRACKER_STATUSES = ["held", "drafted", "applied", "interview", "offer", "hired", "rejected", "ghosted", "withdrawn", "skipped"];

function TrackerEditor({ item, onChange }: { item: App; onChange: () => void }) {
  const [status, setStatus] = useState(item.status);
  const [notes, setNotes] = useState(item.notes);
  const [place, setPlace] = useState(item.location ?? "");
  const [pay, setPay] = useState(item.pay ?? "");
  const [message, setMessage] = useState("");
  const target = { company: item.company, role: item.role, source: item.source, date: item.date };
  const save = async (patch: { status?: string; notes?: string }) => {
    setMessage("");
    try { await send("/api/apply/tracker/update", { target, ...patch }); setMessage("Saved."); onChange(); }
    catch (error) { setMessage((error as Error).message); }
  };
  return <div className="tracker-edit" onClick={(event) => event.stopPropagation()}>
    <label>Status <select value={status} onChange={(event) => { setStatus(event.target.value); save({ status: event.target.value }); }}>
      {[...new Set([item.status, ...TRACKER_STATUSES])].map((s) => <option key={s} value={s}>{s}</option>)}
    </select></label>
    <div className="row gap">
      <label>Location <input value={place} placeholder="City, ST or Remote" onChange={(event) => setPlace(event.target.value)} /></label>
      <label>Pay <input value={pay} placeholder="$30/hr" onChange={(event) => setPay(event.target.value)} /></label>
      <button className="small" disabled={place === (item.location ?? "") && pay === (item.pay ?? "")} onClick={async () => {
        setMessage("");
        try { await send("/api/apply/tracker/meta", { target, location: place, pay }); setMessage("Saved."); onChange(); }
        catch (error) { setMessage((error as Error).message); }
      }}>Save</button>
    </div>
    <label>Notes <textarea rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
    <div className="row gap">
      <button className="small" disabled={notes === item.notes} onClick={() => save({ notes })}>Save notes</button>
      {message && <span className="meta" role="status">{message}</span>}
    </div>
  </div>;
}

function AddApplication({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ company: "", role: "", source: "", status: "held", notes: "" });
  const [error, setError] = useState<string | null>(null);
  if (!open) return <button className="small" onClick={() => setOpen(true)}>Add application</button>;
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: event.target.value });
  return <form className="add-application" onSubmit={async (event) => {
    event.preventDefault();
    setError(null);
    try { await send("/api/apply/tracker/add", form); setOpen(false); setForm({ company: "", role: "", source: "", status: "held", notes: "" }); onDone(); }
    catch (e) { setError((e as Error).message); }
  }}>
    <input required placeholder="Company" value={form.company} onChange={set("company")} />
    <input required placeholder="Role" value={form.role} onChange={set("role")} />
    <input placeholder="Posting link" value={form.source} onChange={set("source")} />
    <select value={form.status} onChange={set("status")}>{TRACKER_STATUSES.map((s) => <option key={s} value={s}>{s === "held" ? "Saved" : s}</option>)}</select>
    <input placeholder="Notes" value={form.notes} onChange={set("notes")} />
    <button type="submit" className="small">Add</button>
    <button type="button" className="small" onClick={() => setOpen(false)}>Cancel</button>
    <ErrorLine error={error} />
  </form>;
}

const matchesText = (q: string, ...fields: (string | null | undefined)[]) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
};
const isNewJob = (r: { is_new?: boolean }) => !!r.is_new;
function LocationOptions({ savedPlace }: { savedPlace: string }) {
  return <>
    <option value="all">Any location</option>
    {__SITE__.homeCities.length > 0 && <option value="home">{__SITE__.homeLabel}</option>}
    <option value="remote">Remote</option>
    {savedPlace && <option value="saved">Saved: {savedPlace}</option>}
    <optgroup label="Largest U.S. cities">
      {MAJOR_CITIES.map((city) => <option value={city.id} key={city.id}>{city.label}</option>)}
    </optgroup>
  </>;
}

function useJobsScroll(page: { current: HTMLDivElement | null }, loaded: boolean) {
  useLayoutEffect(() => {
    const content = page.current;
    if (!loaded || !content) return;
    const key = "jobs.scrollTop";
    const position = Number(sessionStorage.getItem(key)) || 0;
    let restoring = true;
    const observer = new ResizeObserver(restore);

    function restore() {
      if (!restoring) return;
      window.scrollTo(0, position);
      if (Math.abs(window.scrollY - position) < 2) stopRestoring();
    }
    function stopRestoring() {
      restoring = false;
      observer.disconnect();
    }
    function save() {
      if (!restoring) sessionStorage.setItem(key, String(window.scrollY));
    }
    observer.observe(content);
    restore();
    window.addEventListener("scroll", save, { passive: true });
    window.addEventListener("wheel", stopRestoring, { passive: true });
    window.addEventListener("touchstart", stopRestoring, { passive: true });
    window.addEventListener("keydown", stopRestoring);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", save);
      window.removeEventListener("wheel", stopRestoring);
      window.removeEventListener("touchstart", stopRestoring);
      window.removeEventListener("keydown", stopRestoring);
    };
  }, [loaded, page]);
}

type JobsView = "new" | "applying" | "tracker" | "documents" | "profile";
const JOBS_TABS: { id: JobsView; label: string }[] = [
  { id: "new", label: "New jobs" }, { id: "applying", label: "Applying" }, { id: "tracker", label: "Tracker" },
  { id: "documents", label: "Documents" }, { id: "profile", label: "Profile" },
];

function JobsTabs({ view, counts }: { view: JobsView; counts?: Partial<Record<JobsView, number>> }) {
  return <nav className="subtabs" aria-label="Jobs sections">
    {JOBS_TABS.map((t) => <a key={t.id} href={`#/jobs?view=${t.id}`} className={view === t.id ? "active" : ""} aria-current={view === t.id ? "page" : undefined}>
      {t.label}{counts?.[t.id] ? <span className="count"> {counts[t.id]}</span> : null}
    </a>)}
  </nav>;
}

/** Draft documents for any posting by pasting its link (LinkedIn, company site, anything). */
function DraftFromLink({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ url: "", company: "", title: "" });
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value });
  return <Card title="Draft for a posting you found" className="draft-link">
    <form className="add-application" onSubmit={async (event) => {
      event.preventDefault();
      setError(null); setNote(null);
      try {
        askToNotify();
        await send("/api/apply/queue", form);
        setNote(`Drafting a resume and cover letter for ${form.company}. It shows below when ready.`);
        setForm({ url: "", company: "", title: "" });
        onDone();
      } catch (e) { setError((e as Error).message); }
    }}>
      <input required type="url" placeholder="Posting link" value={form.url} onChange={set("url")} />
      <input required placeholder="Company" value={form.company} onChange={set("company")} />
      <input required placeholder="Role" value={form.title} onChange={set("title")} />
      <button type="submit" className="small primary">Draft resume + cover letter</button>
    </form>
    {note && <p className="meta" role="status">{note}</p>}
    <ErrorLine error={error} />
  </Card>;
}

export function JobsPage(props: PageProps) {
  if (props.params.get("view") === "profile") return <>
    <div className="page-head"><h1>Jobs</h1></div>
    <JobsTabs view="profile" />
    <ApplicationProfilePage refresh={props.refresh} onSave={props.bump} />
  </>;
  return <JobsBoard {...props} />;
}

type HiddenRow = { key: string; company: string; title: string; location: string | null; url: string; status: string; category: string; detail: string; rank_score: number | null; first_seen: string };
/** Everything the list is not showing, with the reason, so a good job is never lost without a way to get it back. */
function HiddenJobs({ onRestored }: { onRestored: () => void }) {
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [tick, setTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const params = new URLSearchParams({ category, q });
  const { data } = useData<{ total: number; groups: { category: string; count: number }[]; rows: HiddenRow[]; matching: number }>(`/api/jobs/hidden?${params}`, tick, 5 * 60_000);
  async function restore(key: string) {
    setError(null);
    try { await send("/api/jobs/restore", { key }); setTick((n) => n + 1); onRestored(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="hidden-jobs">
      <div className="row gap wrap">
        <button type="button" className={`small ${category === "" ? "primary" : ""}`} onClick={() => setCategory("")}>All ({data?.total ?? "…"})</button>
        {data?.groups.map((g) => <button type="button" key={g.category} className={`small ${category === g.category ? "primary" : ""}`} onClick={() => setCategory(g.category)}>{g.category} ({g.count})</button>)}
        <input type="search" className="job-search" placeholder="Search hidden jobs" value={q} onChange={(event) => setQ(event.target.value)} />
      </div>
      <ErrorLine error={error} />
      {!data?.rows.length ? <Empty>Nothing hidden for this reason.</Empty> : <>
        <table className="table"><thead><tr><th>Fit</th><th>Company</th><th>Role</th><th>Why it is hidden</th><th /></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.key}>
            <td>{r.rank_score ?? "—"}</td><td>{r.company}</td>
            <td><a href={r.url} onClick={(event) => { event.preventDefault(); openLink(r.url); }}>{r.title}</a><div className="meta">{r.location ?? ""}</div></td>
            <td><span title={r.detail}>{r.category}</span></td>
            <td><button type="button" className="small" onClick={() => restore(r.key)} title="Show this job in the list again">Show again</button></td></tr>)}</tbody></table>
        {data.matching > data.rows.length && <p className="meta">Showing the top {data.rows.length} of {data.matching}. Narrow with a reason or search.</p>}
      </>}
    </div>
  );
}

function JobsBoard({ refresh, bump, params }: PageProps) {
  const { data, error } = useData<{ apps: App[]; ranked: Ranked[]; unranked: number; needsReview: number; health?: { listed: number; hidden: number; titleOnly: number } }>("/api/jobs", refresh);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailJob | null>(null);
  const [screen, setScreen] = useState(() => sessionStorage.getItem("jobs.screen") ?? "hide");
  const [size, setSize] = useState(() => sessionStorage.getItem("jobs.size") ?? "all");
  const [source, setSource] = useState(() => sessionStorage.getItem("jobs.source") ?? "all");
  const [posted, setPosted] = useState(() => sessionStorage.getItem("jobs.posted") ?? "all");
  const [workModel, setWorkModel] = useState(() => sessionStorage.getItem("jobs.work") ?? "all");
  const [payOnly, setPayOnly] = useState(() => sessionStorage.getItem("jobs.pay") === "1");
  const [textOnly, setTextOnly] = useState(() => sessionStorage.getItem("jobs.textOnly") === "1");
  useEffect(() => {
    sessionStorage.setItem("jobs.source", source); sessionStorage.setItem("jobs.posted", posted); sessionStorage.setItem("jobs.work", workModel);
    sessionStorage.setItem("jobs.pay", payOnly ? "1" : "0"); sessionStorage.setItem("jobs.textOnly", textOnly ? "1" : "0");
  }, [source, posted, workModel, payOnly, textOnly]);
  const [term, setTerm] = useState(() => sessionStorage.getItem("jobs.term") ?? "all");
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const application = params.get("application");
  const tracked = params.get("tracker");
  const newJobsView = !application && !tracked && !params.get("stale") && (!params.get("view") || params.get("view") === "new");
  useJobsScroll(pageRef, !!data && newJobsView);
  useEffect(() => {
    if (!data || !tracked) return;
    const card = document.getElementById(`tracker:${tracked}`);
    if (!card) return;
    setOpen(tracked);
    card.scrollIntoView({ block: "center" });
    card.focus({ preventScroll: true });
  }, [!!data, tracked]);
  const [focus, setFocus] = useState<Focus | "all">(() => { const saved = sessionStorage.getItem("jobs.focus") ?? ""; return saved in FOCUS ? saved as Focus : "all"; });
  const [eligibility, setEligibility] = useState(() => sessionStorage.getItem("jobs.eligibility") ?? "all");
  const [query, setQuery] = useState(() => sessionStorage.getItem("jobs.q") ?? "");
  const [place, setPlace] = useState(() => sessionStorage.getItem("jobs.place") ?? "all");
  const [savedPlace, setSavedPlace] = useState(() => localStorage.getItem("jobs.savedPlace") ?? "");
  const [minScore, setMinScore] = useState(() => Number(sessionStorage.getItem("jobs.min") ?? 0));
  const [sortBy, setSortBy] = useState(() => sessionStorage.getItem("jobs.sort") ?? "fit");
  useEffect(() => { sessionStorage.setItem("jobs.sort", sortBy); }, [sortBy]);
  const [trackerQuery, setTrackerQuery] = useState(() => sessionStorage.getItem("jobs.trackerQuery") ?? "");
  const [trackerStatus, setTrackerStatus] = useState(() => params.get("stale") ? "applied" : sessionStorage.getItem("jobs.trackerStatus") ?? "all");
  const staleOnly = params.get("stale") === "1";
  const view = (params.get("view") ?? (application ? "applying" : tracked || staleOnly ? "tracker" : "new")) as JobsView;
  const [trackerPlace, setTrackerPlace] = useState(() => sessionStorage.getItem("jobs.trackerPlace") ?? "all");

  useEffect(() => { sessionStorage.setItem("jobs.q", query); sessionStorage.setItem("jobs.place", place); sessionStorage.setItem("jobs.min", String(minScore)); }, [query, place, minScore]);
  const [limit, setLimit] = useState(() => Math.max(40, Number(sessionStorage.getItem("jobs.limit") ?? 40) || 40));
  useEffect(() => { sessionStorage.setItem("jobs.limit", String(limit)); sessionStorage.setItem("jobs.eligibility", eligibility); }, [limit, eligibility]);
  useEffect(() => {
    sessionStorage.setItem("jobs.trackerQuery", trackerQuery);
    sessionStorage.setItem("jobs.trackerPlace", trackerPlace);
    if (!staleOnly) sessionStorage.setItem("jobs.trackerStatus", trackerStatus);
  }, [trackerQuery, trackerPlace, trackerStatus, staleOnly]);
  useEffect(() => { sessionStorage.setItem("jobs.focus", focus); }, [focus]);
  const ranked = (data?.ranked ?? []).filter((r) => {
    if (screen === "hide" && (r.screened ?? r.leetcode)) return false;
    if (screen === "only" && !(r.screened ?? r.leetcode)) return false;
    if (dismissed.includes(r.key) || (focus !== "all" && !r.fit.focus.includes(focus))) return false;
    if (query && !matchesText(query, r.company, r.title, r.location, r.description)) return false;
    if (!matchesJobLocation(place, r, savedPlace)) return false;
    if (term === "summer" && !r.terms?.includes("Rolling") && !/\bsummer\s+2027\b|\b2027\s+summer\b/i.test(`${r.terms?.join(" ") ?? ""} ${r.title}`)) return false;
    if (term === "co-op" && !r.fit.focus.includes("co_op")) return false;
    if (minScore > 0 && (r.rank_score == null || r.rank_score < minScore)) return false;
    const tier = r.company_size ?? null;
    if (size === "small" && tier !== "startup" && tier !== "growth") return false;
    if (size === "big" && tier !== "large" && tier !== "enterprise") return false;
    if (size === "unknown" && tier) return false;
    if ((size === "startup" || size === "growth") && tier !== size) return false;
    if (source !== "all" && !(r.sources ?? []).includes(source)) return false;
    if (posted !== "all" && r.age > Number(posted)) return false;
    if (workModel !== "all" && workplaceOf(r) !== workModel) return false;
    if (payOnly && !r.pay) return false;
    if (textOnly && r.rank_method === "title") return false;
    if (sortBy === "new" && !isNewJob(r)) return false;
    const checks = [r.fit.graduation.state, r.fit.coOp.state];
    if (eligibility === "conflict") return checks.includes("conflict");
    if (eligibility === "unknown") return checks.includes("unknown");
    if (eligibility === "matches") return !checks.includes("conflict") && !checks.includes("unknown");
    return true;
  });
  // "Best fit first" follows the score shown on each row. Ties keep the server's order (AI-role and company-size boosts), and unscored jobs go last.
  if (sortBy === "fit") ranked.sort((a, b) => (b.rank_score ?? -1) - (a.rank_score ?? -1));
  if (sortBy === "newest" || sortBy === "new") ranked.sort((a, b) => (b.first_seen ?? "").localeCompare(a.first_seen ?? "") || (b.rank_score ?? -1) - (a.rank_score ?? -1));
  const newCount = (data?.ranked ?? []).filter(isNewJob).length;
  const sourceOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const job of data?.ranked ?? []) for (const id of job.sources ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [data?.ranked]);
  const [showHidden, setShowHidden] = useState(false);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [draftNote, setDraftNote] = useState("");
  const togglePick = (key: string) => setPicked((prev) => { const next = new Set(prev); next.has(key) ? next.delete(key) : next.add(key); return next; });
  async function draft(keys: string[], grad?: string) {
    setActionError(null);
    try {
      askToNotify();
      for (const key of keys) await send("/api/apply/queue", grad ? { job_key: key, grad_override: grad } : { job_key: key });
      setPicked(new Set());
      setDraftNote(`Queued ${keys.length} for drafting. Progress shows in the sidebar, and you'll get a notification when each is ready or skipped.`);
      bump();
    } catch (e) { setActionError((e as Error).message); }
  }
  async function dismiss(key: string) {
    setActionError(null);
    try {
      await send("/api/apply/dismiss-job", { key });
      setDismissed((previous) => [...previous, key]);
      bump();
    } catch (e) { setActionError((e as Error).message); }
  }
  const byCol = (col: string) => (data?.apps ?? []).filter((a) => a.column === col
    && (trackerStatus === "all" || a.status === trackerStatus)
    && matchesJobLocation(trackerPlace, a, savedPlace)
    && (!staleOnly || Date.now() - new Date(`${a.last_update}T00:00:00`).getTime() > 35 * 86_400_000)
    && (!trackerQuery || matchesText(trackerQuery, a.company, a.role, a.notes, a.location))).sort((a, b) => b.last_update.localeCompare(a.last_update));
  const submitted = (data?.apps ?? []).filter((a) => !["drafted", "held", "skipped"].includes(a.status));
  const responded = submitted.filter((a) => ["interview", "offer", "hired", "rejected"].includes(a.status));
  return (
    <div className="jobs-page" ref={pageRef}>
      <div className="page-head row">
        <div>
          <h1>Jobs</h1>
          <p className="sub">{submitted.length} submitted · {responded.length} heard back</p>
        </div>
      </div>
      <JobsTabs view={view} counts={{ new: ranked.length, tracker: (data?.apps ?? []).length }} />
      <JobDetail key={detail?.key ?? detail?.url} job={detail} onClose={() => setDetail(null)} onSourceChanged={bump} />
      <ErrorLine error={error ?? actionError} />
      {view === "new" && <Card title="New jobs" className="new-jobs" extra={<div className="new-jobs-head"><span className="count">{data?.unranked ? <b className="unranked">{data.unranked} awaiting ranking</b> : null}{data?.unranked && (data.needsReview || ranked.length) ? " · " : ""}{data?.needsReview ? `${data.needsReview} need posting text${ranked.length ? " · " : ""}` : ""}{ranked.length ? `${ranked.length} available` : ""}</span><JobSearchButton onDone={bump} /></div>}>
        <JobSearchProgress />
        <div className="job-tools">{__SITE__.careerUrl && <button type="button" className="small" onClick={() => openLink(__SITE__.careerUrl)}>{__SITE__.careerLabel} ↗</button>}
          <AddApplication onDone={bump} /></div>
        {(picked.size > 0 || draftNote) && <div className="banner">{picked.size > 0 && <><b>{picked.size} selected</b>
          <button className="small primary" onClick={() => draft([...picked])}>Draft resume + cover letter for {picked.size}</button>
          <button className="small" onClick={() => setPicked(new Set())}>Clear</button></>}
          {draftNote && <span> {draftNote} <a href="#/jobs?view=applying">Open Applying →</a></span>}</div>}
        <div className="job-filters">
          <label>Term <select value={term} onChange={(event) => { setTerm(event.target.value); sessionStorage.setItem("jobs.term", event.target.value); setLimit(40); }}>
            <option value="all">Any term</option><option value="summer">Summer 2027 or rolling</option><option value="co-op">Co-op</option>
          </select></label>
          <label>Focus <select value={focus} onChange={(event) => { setFocus(event.target.value as Focus | "all"); setLimit(40); }}>
            <option value="all">All roles</option>
            {Object.entries(FOCUS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select></label>
          <label>Eligibility <select value={eligibility} onChange={(event) => { setEligibility(event.target.value); setLimit(40); }}>
            <option value="all">All results</option><option value="matches">Checks match</option>
            <option value="unknown">Needs review</option><option value="conflict">Conflicts</option>
          </select></label>
          <label>Location <select value={place} onChange={(event) => { setPlace(event.target.value); setLimit(40); }}>
            <LocationOptions savedPlace={savedPlace} />
          </select></label>
          <label>Saved location <input value={savedPlace} placeholder="City or region" onChange={(event) => { setSavedPlace(event.target.value); localStorage.setItem("jobs.savedPlace", event.target.value); }} /></label>
          <label>Interview screens <select value={screen} onChange={(event) => { setScreen(event.target.value); sessionStorage.setItem("jobs.screen", event.target.value); setLimit(40); }}><option value="all">Show all</option><option value="hide">Hide known coding screens</option><option value="only">Known coding screens</option></select></label>
          <label>Company size <select value={size} onChange={(event) => { setSize(event.target.value); sessionStorage.setItem("jobs.size", event.target.value); setLimit(40); }}>
            <option value="all">Any size</option><option value="small">Startups &amp; growth stage</option><option value="startup">Startups only</option>
            <option value="growth">Growth stage only</option><option value="big">Large &amp; enterprise</option><option value="unknown">Size not known</option>
          </select></label>
          <label>Source <select value={source} onChange={(event) => { setSource(event.target.value); setLimit(40); }}>
            <option value="all">Any source</option>
            {sourceOptions.map(([id, count]) => <option key={id} value={id}>{sourceLabel(id)} ({count})</option>)}
          </select></label>
          <label>Posted <select value={posted} onChange={(event) => { setPosted(event.target.value); setLimit(40); }}>
            <option value="all">Any time</option><option value="3">Last 3 days</option><option value="7">Last week</option><option value="14">Last 2 weeks</option><option value="30">Last month</option>
          </select></label>
          <label>Work model <select value={workModel} onChange={(event) => { setWorkModel(event.target.value); setLimit(40); }}>
            <option value="all">Any</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option>
          </select></label>
          <label className="check-filter"><input type="checkbox" checked={payOnly} onChange={(event) => { setPayOnly(event.target.checked); setLimit(40); }} /> Pay listed</label>
          <label className="check-filter" title="Hide scores estimated from the title alone"><input type="checkbox" checked={textOnly} onChange={(event) => { setTextOnly(event.target.checked); setLimit(40); }} /> Scored from posting text</label>
          <label>Min fit <select value={minScore} onChange={(event) => { setMinScore(Number(event.target.value)); setLimit(40); }}>
            {[0, 60, 70, 75, 80, 85].map((n) => <option key={n} value={n}>{n ? `${n}+` : "Any"}</option>)}
          </select></label>
          <label>Show <select value={sortBy} onChange={(event) => { setSortBy(event.target.value); setLimit(40); }}>
            <option value="fit">Best fit first</option><option value="blend">Fit, AI roles and small teams</option><option value="newest">Newest first</option><option value="new">From the last refresh or search ({newCount})</option>
          </select></label>
          <input type="search" className="job-search" placeholder="Search company, role, description" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(40); }} />
        </div>
        {data?.health && <p className="meta job-health">Showing {ranked.length} of {data.health.listed} listed
          {data.health.titleOnly ? ` · ${data.health.titleOnly} scored from the title only` : ""}
          {data.unranked ? ` · ${data.unranked} awaiting a score` : ""} · <button type="button" className="link" onClick={() => setShowHidden((v) => !v)}>{data.health.hidden} hidden {showHidden ? "▾" : "▸"}</button></p>}
        {showHidden && <HiddenJobs onRestored={bump} />}
        {!ranked.length ? <Empty>{data?.ranked.length ? "No postings match these filters." : "No current postings. Refresh job feeds to look for more."}</Empty> : (
          <table className="table">
            <thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={!!picked.size && ranked.slice(0, limit).every((r) => picked.has(r.key))}
              onChange={(event) => setPicked(event.target.checked ? new Set(ranked.slice(0, limit).map((r) => r.key)) : new Set())} /></th><th>Fit</th><th>Company</th><th>Role</th><th>Location</th><th>Pay</th><th>Age</th><th className="actions-col" /></tr></thead>
            <tbody>
              {ranked.slice(0, limit).map((r) => (
                  <tr key={r.key}>
                    <td><input type="checkbox" aria-label={`Select ${r.title} at ${r.company}`} checked={picked.has(r.key)} onChange={() => togglePick(r.key)} /></td>
                    <td><span className={`score ${r.rank_score == null ? "" : r.rank_score >= 75 ? "hi" : r.rank_score >= 60 ? "mid" : "lo"}`} title={r.rank_method === "title" ? "Estimated from the title only because the posting text isn't available" : r.learned ? `${r.base_score} ${r.learned.delta > 0 ? "+" : "−"} ${Math.abs(r.learned.delta)} from what you apply to and remove` : undefined}>{r.rank_score == null ? (r.status === "needs_review" ? "Review" : "Unranked") : `${r.rank_method === "title" ? "~" : ""}${Math.round(r.rank_score)}`}</span></td>
                    <td>{r.company}{r.company_size && (r.company_size === "startup" || r.company_size === "growth") && <span className={`chip size-${r.company_size}`} title="Smaller teams where your work is more likely to ship. Approximate; edit data/company-size.json to correct it.">{SIZE_LABEL[r.company_size]}</span>}{isNewJob(r) && <span className="chip new">New</span>}{r.leetcode && <span className="chip warn" title={r.ai_title ? "This employer is known for LeetCode-style screens, though some AI teams there skip them. Check the interview process before applying." : "This employer is known for LeetCode-style coding screens, so the role is moved down the list"}>{r.ai_title ? "Coding screen possible" : "Coding screen"}</span>}</td><td>{r.title}{r.fit.focus.length > 0 && <div className="meta job-focus">{r.fit.focus.map((key) => FOCUS[key]).join(" · ")}</div>}</td>
                    <td>{r.location ?? "—"}</td><td title={r.pay ?? undefined}>{r.pay_hourly ?? r.pay ?? "—"}</td>
                    <td title={r.posted ? `Posted ${r.posted}` : `First seen ${r.first_seen} (posting date unknown, at least this old)`}>{r.posted ? "" : "≥"}{r.age}d</td>
                    <td className="actions-cell"><div className="job-actions">
                      <ApplyButton jobKey={r.key} url={r.url} onDone={bump} />
                      {r.fit.graduation.state === "conflict"
                        ? (r.fit.graduation.alternatives?.length
                          ? r.fit.graduation.alternatives.map((d) => <button key={d} className="small" title={`The posting's graduation window excludes ${DEFAULT_GRADUATION}. Draft this one application stating ${d}.`} onClick={() => draft([r.key], d)}>Draft as {d.replace("December", "Dec")}</button>)
                          : <span className="chip warn" title={r.fit.graduation.posting ?? ""}>Grad window doesn't fit</span>)
                        : <button className="small" title="Write a tailored resume and cover letter, without opening the application" onClick={() => draft([r.key])}>Draft docs</button>}
                      <button className="small" onClick={() => setDetail({ ...r, title: r.title })}>Details</button>
                      <FitDetails job={r} />
                      <button className="small quiet" title="Hide this posting" aria-label={`Dismiss ${r.title} at ${r.company}`} onClick={() => dismiss(r.key)}>✕</button>
                    </div></td>
                  </tr>
              ))}
            </tbody>
          </table>
        )}
        {ranked.length > limit && <button className="small" onClick={() => setLimit(limit + 40)}>Show more jobs</button>}
      </Card>}
      {view === "applying" && <>
        <DraftFromLink onDone={bump} />
        <ApplyQueue refresh={refresh} onChange={bump} selectedId={application} reviewAnswers={params.get("review") === "answers"} onDetail={setDetail} />
        <StatusSuggestions refresh={refresh} onChange={bump} />
      </>}
      {view === "documents" && <DocumentsCard refresh={refresh} />}
      {view === "tracker" && <>
      <div className="job-filters tracker-filters">
        <input type="search" className="job-search" placeholder="Search applications and notes" value={trackerQuery} onChange={(event) => setTrackerQuery(event.target.value)} />
        <label>Status <select value={trackerStatus} onChange={(event) => setTrackerStatus(event.target.value)}>
          <option value="all">All</option>{TRACKER_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
        </select></label>
        <label>Location <select value={trackerPlace} onChange={(event) => setTrackerPlace(event.target.value)}>
          <LocationOptions savedPlace={savedPlace} />
        </select></label>
        {staleOnly && <a className="button" href="#/jobs">Showing 5+ weeks with no reply · Show all</a>}
        <AddApplication onDone={bump} />
      </div>
      <div className="board" aria-label="Application tracker">
        {COLUMNS.map((col) => (
          <div key={col} className="column">
            <h3>{col} <span className="count">{byCol(col).length}</span></h3>
            {byCol(col).map((a) => {
              const id = trackerKey(a);
              return (
                <div key={id} id={`tracker:${id}`} tabIndex={-1} className={`job-card status-${a.status}`} onClick={() => setOpen(open === id ? null : id)}>
                  <div className="title">{a.company}</div>
                  <div className="meta">{[a.role, a.location, a.pay].filter(Boolean).join(" · ")}</div>
                  <div className="meta row">
                    {a.fit_score != null && <span className={`score ${a.fit_score >= 75 ? "hi" : a.fit_score >= 60 ? "mid" : "lo"}`}>{a.fit_score}</span>}
                    <span>{relDay(a.last_update)}</span>
                    {a.source?.startsWith("http") && <a href={a.source} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Posting ↗</a>}
                  </div>
                  <div className="row gap">
                    <button className="small" onClick={(event) => { event.stopPropagation(); setDetail({ ...a, title: a.role, url: a.source }); }}>Details</button>
                    <DeleteApplicationButton label={`${a.company} · ${a.role}`} onDelete={async () => {
                      const { id } = await send<{ id: number | null }>("/api/apply/tracker/delete", {
                        company: a.company, role: a.role, source: a.source, date: a.date,
                      });
                      if (id != null) await desktop?.apply.close(id);
                      bump();
                    }} />
                  </div>
                  {open === id && <div className="notes">{a.channel && <div><b>Channel:</b> {a.channel}</div>}<TrackerEditor key={`${a.status}|${a.notes}`} item={a} onChange={bump} /><TrackerNextAction item={a} onChange={bump} /></div>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      </>}

    </div>
  );
}


function RecentStudyFiles({ refresh }: { refresh: number }) {
  const { data, error } = useData<DriveFile[]>("/api/drive", refresh);
  const [q, setQ] = useState("");
  const files = (data ?? []).filter((f) => f.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <input className="search" placeholder="Search files…" value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorLine error={error} />
      <Card title={`${files.length} files`}>
        {!files.length ? <Empty>No Drive files yet. Connect Google in Setup.</Empty> : (
          <table className="table">
            <thead><tr><th>Name</th><th>Type</th><th>Course</th><th>Edited</th></tr></thead>
            <tbody>{files.map((f) => (
              <tr key={f.id}><td><a href={f.url} target="_blank" rel="noreferrer">{f.name}</a></td><td>{kind(f.mime)}</td><td>{f.course ?? ""}</td><td>{relDay(f.modified)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>
    </>
  );
}

// ---------- AI ----------
const AI_TASKS: { id: AiTask; label: string; detail: string }[] = [
  { id: "draft", label: "Application drafting", detail: "CVs and cover letters" },
  { id: "answer", label: "Form answers", detail: "Custom application questions" },
  { id: "search", label: "Job search", detail: "Scraping new postings" },
  { id: "rank", label: "Job ranking", detail: "Scoring postings against your profile" },
];
const compactNumber = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n || 0);
type LimitWindow = { usedPercent: number; remainingPercent: number; durationMins: number | null; resetsAt: number | null; resetLabel: string | null };
type ProviderLimits = { provider: "claude" | "openai"; status: "ok" | "unavailable"; fiveHour: LimitWindow | null; weekly: LimitWindow | null; checkedAt: string; error?: string };
const resetText = (value: LimitWindow) => value.resetLabel ?? (value.resetsAt ? new Date(value.resetsAt * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "reset unavailable");

const MODEL_OPTIONS: Record<"claude" | "openai", { value: string; label: string }[]> = {
  claude: [
    { value: "claude-opus-5-5", label: "Opus 5.5" },
    { value: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    { value: "claude-haiku-5-5", label: "Haiku 5.5" },
    { value: "claude-fable-5-2", label: "Fable 5.2" },
    { value: "opus", label: "Opus 5.5 (latest)" },
    { value: "sonnet", label: "Sonnet 5.5 (latest)" },
    { value: "haiku", label: "Haiku 5.5 (latest)" },
  ],
  openai: [
    { value: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
    { value: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
  ],
};

function ModelSelect({ provider, label, value, onChange }: { provider: "claude" | "openai"; label: string; value: string; onChange: (v: string) => void }) {
  const options = MODEL_OPTIONS[provider];
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {!options.some((o) => o.value === value) && <option value={value}>{value} (custom)</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function AiPage() {
  const { ai, error, save, reload } = useAi();
  const limits = useData<ProviderLimits[]>("/api/ai/limits", 0, 2 * 60_000);
  const [models, setModels] = useState(ai.models);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState(() => sessionStorage.getItem("ai.tab") ?? "models");
  useEffect(() => { sessionStorage.setItem("ai.tab", tab); }, [tab]);
  useEffect(() => { setModels(ai.models); }, [ai.models]);

  const providerUsage = (provider: "claude" | "openai") => ai.usage.summary.filter((r) => r.provider === provider);
  const totals = (provider: "claude" | "openai") => providerUsage(provider).reduce((sum, row) => ({
    runs: sum.runs + Number(row.runs),
    tokens: sum.tokens + Number(row.input_tokens) + Number(row.output_tokens),
    cost: sum.cost + Number(row.cost_usd ?? 0),
  }), { runs: 0, tokens: 0, cost: 0 });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setSaved(false);
    try { await save({ models }); setSaved(true); reload(); setTimeout(() => setSaved(false), 2500); }
    finally { setSaving(false); }
  };

  return (
    <>
      <div className="page-head">
        <h1>AI</h1>
        <p className="sub">One provider switch controls chat, job search, application drafting, and form answers. Models can still be tuned per task.</p>
      </div>
      {error && <div className="banner bad">{error}</div>}
      <nav className="subtabs" aria-label="AI sections">
        {[["models", "Models"], ["memory", "Profile memory"], ["usage", "Usage and limits"]].map(([id, label]) =>
          <a key={id} href="#/ai" className={tab === id ? "active" : ""} onClick={(event) => { event.preventDefault(); setTab(id); }}>{label}</a>)}
      </nav>
      {tab === "models" && <Card title="Default provider" extra={<span className="count">Used everywhere</span>}>
        <div className="provider-cards">
          {(["claude", "openai"] as const).map((provider) => (
            <button key={provider} className={`provider-card ${ai.provider === provider ? "selected" : ""}`} onClick={() => save({ provider })}>
              <span className="provider-mark">{provider === "claude" ? "C" : "G"}</span>
              <span className="grow"><b>{assistantName(provider)}</b><small>{provider === "claude" ? "Claude Code + claude.ai" : "Codex + chatgpt.com"}</small></span>
              <span className={`availability ${ai.available[provider] ? "ok" : "bad"}`}>{ai.available[provider] ? "Ready" : "CLI missing"}</span>
            </button>
          ))}
        </div>
        <p className="meta ai-note">The embedded chat uses the provider’s website. Automations use its signed-in local CLI, so the dashboard stores no AI API key.</p>
      </Card>}
      {tab === "memory" && <ProfileMemory />}
      {tab === "usage" && <Card title="Account limits" extra={<button className="small" onClick={limits.reload}>Refresh</button>}>
        <div className="quota-grid">
          {(["claude", "openai"] as const).map((provider) => {
            const usage = limits.data?.find((item) => item.provider === provider);
            return <section className="quota-provider" key={provider}>
              <header><b>{assistantName(provider)}</b><span>{usage?.status === "ok" ? `Checked ${ago(usage.checkedAt)}` : "Account usage"}</span></header>
              {!usage ? <div className="quota-loading">Reading signed-in account…</div> : usage.status !== "ok" ? <div className="quota-loading">Unavailable · {usage.error}</div> : ([
                ["5 hours", usage.fiveHour], ["Weekly", usage.weekly],
              ] as [string, LimitWindow | null][]).map(([label, value]) => value ? <div className="quota-window" key={label}>
                <div><b>{label}</b><span>{value.usedPercent}% used · {value.remainingPercent}% left</span></div>
                <div className="quota-track" aria-label={`${assistantName(provider)} ${label}: ${value.usedPercent}% used`}><span style={{ width: `${Math.min(100, value.usedPercent)}%` }} /></div>
                <small>Resets {resetText(value)}</small>
              </div> : <div className="quota-loading" key={label}>{label} limit not reported for this plan.</div>)}
            </section>;
          })}
        </div>
        {limits.error && <p className="meta ai-note">Could not refresh limits: {limits.error}</p>}
        <p className="meta ai-note">These are the signed-in account limits shared across each provider’s apps and CLI. Dashboard-only token totals remain below.</p>
      </Card>}
      <div className="ai-grid">
        {tab === "models" && <Card title="Model routing" extra={saved ? <span className="saved">Saved</span> : undefined}>
          <form onSubmit={submit}>
            <div className="model-grid model-head"><span>Task</span><span>Claude</span><span>ChatGPT</span></div>
            {AI_TASKS.map((task) => (
              <div className="model-grid" key={task.id}>
                <label><b>{task.label}</b><small>{task.detail}</small></label>
                <ModelSelect provider="claude" label={`Claude ${task.label} model`} value={models.claude[task.id]} onChange={(v) => setModels((m) => ({ ...m, claude: { ...m.claude, [task.id]: v } }))} />
                <ModelSelect provider="openai" label={`ChatGPT ${task.label} model`} value={models.openai[task.id]} onChange={(v) => setModels((m) => ({ ...m, openai: { ...m.openai, [task.id]: v } }))} />
              </div>
            ))}
            <div className="form-actions"><button className="primary" disabled={saving}>{saving ? "Saving…" : "Save models"}</button></div>
          </form>
        </Card>}
        {tab === "usage" && <Card title="Automation usage" extra={<span className="count">Last 30 days</span>}>
          <div className="usage-pair">
            {(["claude", "openai"] as const).map((provider) => {
              const total = totals(provider);
              return <div className="usage-total" key={provider}><span>{assistantName(provider)}</span><b>{total.runs}</b><small>runs</small><strong>{compactNumber(total.tokens)} tokens</strong>{total.cost > 0 && <small>${total.cost.toFixed(2)} reported</small>}</div>;
            })}
          </div>
          <table className="table usage-table">
            <thead><tr><th>Provider</th><th>Task</th><th>Runs</th><th>Tokens</th></tr></thead>
            <tbody>
              {ai.usage.summary.length ? ai.usage.summary.map((row) => <tr key={`${row.provider}:${row.task}`}><td>{assistantName(row.provider)}</td><td>{AI_TASKS.find((t) => t.id === row.task)?.label ?? row.task}</td><td>{row.runs}</td><td>{compactNumber(Number(row.input_tokens) + Number(row.output_tokens))}</td></tr>)
                : <tr><td colSpan={4} className="muted">Usage appears after the first job search, draft, or form-answer run.</td></tr>}
            </tbody>
          </table>
          <p className="meta ai-note">Token counts cover dashboard automations. The chat websites do not expose per-message token usage to this app.</p>
        </Card>}
      </div>
    </>
  );
}

// ---------- Setup ----------
type Check = { id: string; label: string; status: "ok" | "warn" | "fail" | "todo"; detail: string; fix?: string };

export function SetupPage({ refresh, params, bump }: PageProps) {
  const checks = useData<Check[]>("/api/setup", refresh, 5 * 60_000);
  const status = useData<{ accounts: string[]; accountInfo: AccountInfo[]; googleClient: boolean; sync: { source: string; last_ok: string | null; last_error: string | null; items: number }[] }>("/api/status", refresh);
  const connected = params.get("connected");
  const err = params.get("error");
  const icon = { ok: "✓", warn: "!", fail: "✕", todo: "○" };
  const done = checks.data?.filter((c) => c.status === "ok").length ?? 0;

  async function remove(email: string) {
    if (!confirm(`Disconnect ${email}? Its cached mail, events and files are removed from the dashboard.`)) return;
    await post(`/api/google/accounts/${encodeURIComponent(email)}`, "DELETE");
    bump();
  }

  return (
    <>
      <div className="page-head row">
        <div><h1>Setup</h1><p className="sub">{done} of {checks.data?.length ?? "…"} checks passing. Step-by-step instructions are in SETUP.md.</p></div>
        <button onClick={() => { checks.reload(); status.reload(); }}>Re-run checks</button>
      </div>
      {connected && <div className="banner ok">Connected {connected}. Syncing now.</div>}
      {err && <div className="banner bad">{err}</div>}
      <Card title="Checklist">
        {!checks.data ? <Empty>Running checks…</Empty> : (
          <ul className="checks">
            {checks.data.map((c) => (
              <li key={c.id} className={`check-row ${c.status}`}>
                <span className="badge">{icon[c.status]}</span>
                <div className="grow"><div className="title">{c.label}</div><div className="meta">{c.detail}</div>{c.fix && c.status !== "ok" && <div className="fix">→ {c.fix}</div>}
                  {c.id === "canvas-feed" && c.status !== "ok" && <CanvasFeedForm onSaved={() => { checks.reload(); bump(); }} />}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="grid two">
        <Card title="Google accounts" extra={status.data?.googleClient ? <a className="button primary" href="/api/google/connect">+ Connect Google account</a> : <span className="count">Add the OAuth client first</span>}>
          {!status.data?.accounts.length ? <Empty>No accounts connected. Access is read-only: Calendar, Gmail and Drive.</Empty> : (
            <ul className="list">{status.data.accountInfo.map((a) => {
              const h = hoursLeft(a);
              const expired = a.needsReconnect || (h !== null && h <= 0);
              return (
                <li key={a.email} className="acct">
                  <span className="grow">{a.email}
                    <div className={`meta ${expired ? "err" : ""}`}>
                      {expired ? "Sign-in expired" : h === null ? `Connected ${ago(a.connectedAt)}` : `Sign-in expires in ${h >= 24 ? `${Math.floor(h / 24)}d ${Math.round(h % 24)}h` : `${Math.round(h)}h`}`}
                    </div>
                  </span>
                  <a className="button" href={reconnectUrl(a.email)}>Reconnect</a>
                  <button className="link" onClick={() => remove(a.email)}>Disconnect</button>
                </li>
              );
            })}</ul>
          )}
        </Card>
        <HandshakeCard />
        <Card title="Sync status">
          {!status.data?.sync.length ? <Empty>Nothing has synced yet.</Empty> : (
            <ul className="list">{status.data.sync.map((s) => (
              <li key={s.source} className={`sync-row ${s.last_error ? "bad" : ""}`}>
                <span className="grow"><b>{s.source}</b>{s.last_error && <div className="meta err">{s.last_error}</div>}</span>
                <span className="meta">{s.items} items · {ago(s.last_ok)}</span>
              </li>
            ))}</ul>
          )}
        </Card>
      </div>
    </>
  );
}
