import { DocFile } from "./documents";
import { askToNotify } from "./activity";
import { DEFAULT_GRADUATION, GRAD_ALTERNATIVES, type graduationRetry } from "../../server/apply/job-fit";
import { useEffect, useRef, useState } from "react";
import { ago, get, useData } from "./api";
import { desktop, openLink } from "./desktop";
import { handshakeIsStale, readHandshake } from "./handshake";
import { ApplicationAnswers } from "./application-profile";
import { Card, Empty, ErrorLine, send } from "./ui";
import "./jobs.css";

export type DetailJob = { company: string; title: string; url?: string | null; key?: string; location?: string | null; pay?: string | null; description?: string | null; rank_note?: string | null };
type PayDetails = { min?: number; max?: number; currency?: string; period?: string; source?: string };
type Posting = { discoveryUrl?: string | null; postingUrl?: string | null; applyUrl?: string | null; route?: "employer" | "listing" | "manual"; description?: string | null; descriptionSource?: string | null; descriptionKind?: "full" | "excerpt" | "unavailable"; deadline?: string | null; location?: string | null; locations?: string[]; workplace?: string | null; remoteRegion?: string | null; pay?: string | null; payDetails?: PayDetails | null; compensation?: { label: string | null; location: string | null; pay: PayDetails }[]; status?: "verified" | "unverified" | "closed"; checkedAt?: string | null };
function formatPay(pay?: PayDetails | null) {
  if (!pay || (pay.min == null && pay.max == null)) return null;
  const value = (n: number) => `${pay.currency ?? ""} ${n.toLocaleString()}`.trim();
  return `${pay.min == null ? `Up to ${value(pay.max!)}` : pay.max == null ? `From ${value(pay.min)}` : pay.min === pay.max ? value(pay.min) : `${value(pay.min)}–${value(pay.max)}`}${pay.period ? ` / ${pay.period}` : ""}${pay.source ? ` (${pay.source})` : ""}`;
}

export function JobDetail({ job, onClose, onSourceChanged }: { job: DetailJob | null; onClose: () => void; onSourceChanged?: () => void }) {
  const [posting, setPosting] = useState<Posting | null>(null);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [source, setSource] = useState<string | null>(null);
  const [sourceMessage, setSourceMessage] = useState("");
  const [savingSource, setSavingSource] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { setSource(null); setSourceMessage(""); }, [job]);
  useEffect(() => {
    setPosting(null); setError("");
    if (!job) return;
    let active = true;
    const params = new URLSearchParams({ url: job.url ?? "", key: job.key ?? "", refresh: retryCount ? "1" : "0" });
    get<Posting>(`/api/jobs/posting?${params}`).then((result) => { if (active) setPosting(result); }).catch(() => { if (active) setError("Posting details could not be verified."); });
    return () => { active = false; };
  }, [job, retryCount]);
  useEffect(() => {
    if (!job) return;
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, [job]);
  useEffect(() => {
    if (!job) return;
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [job, onClose]);
  if (!job) return null;
  const currentSource = posting?.postingUrl ?? posting?.applyUrl ?? job.url ?? "";
  const links = [
    { label: posting?.route === "employer" ? "Employer application" : posting?.route === "manual" ? "Review destination" : "Listing", url: posting?.applyUrl },
    { label: "Employer posting", url: posting?.postingUrl },
    { label: "Original listing", url: posting?.discoveryUrl ?? job.url },
  ].filter((link, i, all) => !!link.url && /^https?:\/\//i.test(link.url) && all.findIndex((other) => other.url === link.url) === i);
  return <aside className="job-detail" role="region" aria-label="Job details">
    <div className="job-detail-head"><div><h2>{job.title}</h2><p>{job.company}</p></div><button ref={closeButton} className="small" onClick={onClose}>Close</button></div>
    <dl><dt>Location</dt><dd>{posting?.locations?.length ? posting.locations.join("; ") : posting?.location || job.location || "Unknown"}</dd>
      {posting?.workplace && <><dt>Workplace</dt><dd>{posting.workplace}</dd></>}{posting?.remoteRegion && <><dt>Remote region</dt><dd>{posting.remoteRegion}</dd></>}
      <dt>Pay</dt><dd>{posting?.pay || formatPay(posting?.payDetails) || job.pay || "Unknown"}{posting?.compensation?.map((item, index) => <div key={index}>{[item.label, item.location, formatPay(item.pay)].filter(Boolean).join(" · ")}</div>)}</dd><dt>Posting status</dt><dd>{posting?.status ?? "Unverified"}{posting?.checkedAt ? ` · checked ${new Date(posting.checkedAt).toLocaleString()}` : ""}</dd>
      {posting?.deadline && <><dt>Deadline</dt><dd>{posting.deadline}</dd></>}
      <dt>Source</dt><dd>{posting?.descriptionSource || "Unknown"}</dd></dl>
    <div className="row gap">{links.map((link) => <a key={link.label} href={link.url!} target="_blank" rel="noreferrer">{link.label} ↗</a>)}</div>
    {job.key && onSourceChanged && (source === null
      ? <button className="small" onClick={() => setSource(currentSource)}>Edit source link</button>
      : <form className="job-source-form" onSubmit={async (event) => {
        event.preventDefault();
        setSavingSource(true); setSourceMessage("");
        try {
          const result = await send<{ message: string }>("/api/jobs/source", { key: job.key, url: source }, "PUT");
          setSourceMessage(result.message);
          setSource(null); setRetryCount((n) => n + 1); onSourceChanged();
        } catch (error) { setSourceMessage((error as Error).message); }
        finally { setSavingSource(false); }
      }}>
        <label>Posting link <input required type="url" maxLength={4096} value={source} disabled={savingSource} onChange={(event) => setSource(event.target.value)} /></label>
        <div className="row gap">
          <button type="submit" className="small" disabled={savingSource}>{savingSource ? "Fetching posting…" : "Save link and rerank"}</button>
          <button type="button" className="small" disabled={savingSource} onClick={() => setSource(null)}>Cancel</button>
        </div>
      </form>)}
    {sourceMessage && <p className="meta" role="status">{sourceMessage}</p>}
    {posting?.route === "listing" && <p className="meta">The application destination could not be verified; this opens the listing.</p>}
    {posting?.route === "manual" && <p className="meta">Complete Easy Apply on the original listing.</p>}
    {error && <p className="meta" role="status">{error}</p>}
    {(error || posting?.status === "unverified") && <button className="small" onClick={() => setRetryCount((n) => n + 1)}>Refresh posting details</button>}
    <h3>{posting?.descriptionKind === "excerpt" ? "Saved description excerpt" : "Job description"}</h3>
    <div className="job-detail-description">{(posting ? posting.description : job.description) || "No description available."}</div>
    {job.rank_note && !sourceMessage && <section><h3>Ranking note</h3><p>{job.rank_note}</p></section>}
  </aside>;
}

type Item = {
  id: number; company: string; title: string; url: string; ats: string; status: string;
  fit_score: number | null; verdict: string | null; cv_pdf: string | null; cl_pdf: string | null;
  note: string | null; log: string; updated_at: string; cl_txt?: string | null;
  grad_override?: string | null;
  employer_count?: number;
  grad_retry?: ReturnType<typeof graduationRetry>;
  resume_doc?: string | null; cover_doc?: string | null; location?: string | null; pay?: string | null;
  description?: string | null; rank_note?: string | null;
};

const LABEL: Record<string, string> = {
  opened: "Opened", queued: "Queued", drafting: "Drafting…", draft_failed: "Draft failed", skipped: "Skipped", ready: "Ready",
  filling: "Filling…", needs_you: "Needs you", submitted: "Submitted", failed: "Failed",
};
const ATS: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", linkedin: "LinkedIn", generic: "Company site" };

export function ApplyButton({ jobKey, onDone }: { jobKey: string; url: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function start() {
    const tab = desktop ? null : window.open("about:blank", "_blank");
    if (!desktop && !tab) { setError("The browser blocked the new tab. Allow pop-ups to open the application."); return; }
    if (tab) tab.opener = null;
    setBusy(true);
    setError("");
    try {
      const item = await send<Item>("/api/apply/queue", { job_key: jobKey, prepare: false });
      onDone();
      if (desktop) {
        const opened = await desktop.apply.open(item.id);
        if (opened && !opened.ok && opened.error) setError(opened.error);
      } else {
        const result = await get<{ url?: string; status?: string }>(`/api/apply/${item.id}/open-url`);
        if (result.status === "closed") throw new Error("The employer has closed this posting.");
        if (!result.url) throw new Error("No application destination is available. Review the posting details.");
        if (tab) tab.location.href = result.url;
      }
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="job-apply">
    <button className="small primary" disabled={busy} onClick={start}>{busy ? "Opening…" : desktop ? "Apply" : "Open application"}</button>
    {error && <span role="alert" className="job-error">{error}</span>}
  </div>;
}

export function DeleteApplicationButton({ label, onDelete, disabled = false }: { label: string; onDelete: () => Promise<void>; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    if (!confirm(`Delete ${label} and its generated application files?`)) return;
    setBusy(true);
    setError("");
    try { await onDelete(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <span className="job-apply">
    <button type="button" className="small" disabled={disabled || busy} onClick={(event) => { event.stopPropagation(); void remove(); }}>{busy ? "Deleting…" : "Delete"}</button>
    {error && <span role="alert" className="job-error">{error}</span>}
  </span>;
}

type JobSearchState = { status: "idle" | "running" | "done" | "failed" | "cancelled"; mode?: "default" | "extended" | "rank"; finishedAt?: string; summary?: string };

/** Refresh public feeds or explicitly request the extended AI workflow. */
export function JobSearchButton({ onDone }: { onDone: () => void }) {
  const [st, setSt] = useState<JobSearchState>({ status: "idle" });
  const [error, setError] = useState<string | null>(null);
  const running = st.status === "running";
  const prev = useRef(st.status);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => { get<JobSearchState>("/api/jobsearch").then(setSt).catch(() => {}); }, []);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { get<JobSearchState>("/api/jobsearch").then(setSt).catch(() => {}); }, 5000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (prev.current === "running" && st.status !== "running") onDoneRef.current();
    prev.current = st.status;
  }, [st.status]);

  const [handshake, setHandshake] = useState<{ busy: boolean; message: string }>({ busy: false, message: "" });
  const readFromHandshake = async () => {
    setHandshake({ busy: true, message: "Handshake: starting…" });
    const result = await readHandshake((message) => setHandshake({ busy: true, message }));
    setHandshake({ busy: false, message: result.message });
    return result.ok;
  };
  const start = async (mode: "default" | "extended" | "rank") => {
    setError(null);
    // A feed refresh also reads Handshake first when the desktop app is open and the last read is old. A signed-out Handshake never blocks the refresh.
    if (mode === "default" && desktop && handshakeIsStale()) await readFromHandshake();
    try { setSt(await send<JobSearchState>("/api/jobsearch", { mode })); }
    catch (e) { setError(String((e as Error).message ?? e)); }
  };

  return (
    <span className="search-controls">
      <button className="small" disabled={running || handshake.busy} onClick={() => start("default")}>{running ? (st.mode === "rank" ? "Ranking…" : "Searching…") : handshake.busy ? "Reading Handshake…" : "Refresh job feeds"}</button>
      {running ? <button className="small" onClick={async () => {
        try { await send("/api/jobsearch/cancel", {}); } catch (e) { setError((e as Error).message); }
      }}>{st.mode === "rank" ? "Cancel ranking" : "Cancel search"}</button> : <>
        <button className="small primary" onClick={() => start("rank")} title="Scores new postings with keyword rules, then has the Job ranking AI model score the most promising ones against your profile">Rank new jobs</button>
        <button className="small" onClick={() => start("extended")} title="Searches additional sources and ranks roles using your selected provider">Extended AI search</button>
        {desktop && <button className="small" disabled={handshake.busy} onClick={readFromHandshake} title="Reads Handshake internship searches through your signed-in session. Postings that apply through Handshake are kept too.">{handshake.busy ? "Reading…" : "Read Handshake"}</button>}
      </>}
      {handshake.message && <span className="search-status" title={handshake.message}>{handshake.message.slice(0, 140)}</span>}
      {!running && st.finishedAt && (
        <span className={`search-status ${st.status}`} title={st.summary}>{st.status === "failed" ? "Failed" : st.status === "cancelled" ? "Cancelled" : "Done"} {ago(st.finishedAt)}{st.summary ? ` · ${st.summary.slice(-120)}` : ""}</span>
      )}
      {error && <span className="error">{error}</span>}
    </span>
  );
}

type Bar = { done: number; total: number | null; label: string };
type SearchSource = { id: string; status: string; checkedAt?: string | null; received: number; accepted: number; error?: string | null };
type SearchProgress = { searchSources?: SearchSource[]; status: JobSearchState["status"]; mode?: "default" | "extended" | "rank"; startedAt?: string; progress?: { phase: "search" | "rank"; search: Bar & { found: number }; rank: Bar } | null };

function ProgressRow({ title, bar, detail, state }: { title: string; bar: Bar; detail: string; state: "active" | "waiting" | "done" }) {
  const known = bar.total != null && bar.total > 0;
  // The work is counted but the run has not exited yet: it is saving results, so do not sit at 100%.
  const finishing = state === "active" && known && bar.done >= bar.total!;
  const pct = state === "done" ? 100 : known ? Math.round((Math.min(bar.done, bar.total!) / bar.total!) * 100) : 0;
  return (
    <div className={`search-progress-row ${state}`}>
      <div className="search-progress-head">
        <strong>{title}</strong>
        <span className="meta">{state === "done" ? "Done" : state === "waiting" ? "Waiting for the search" : finishing ? `All ${bar.total} scored · saving results…` : known ? `${Math.min(bar.done, bar.total!)} of ${bar.total} · ${pct}%` : "Working…"}</span>
      </div>
      {state === "active" && (!known || finishing)
        ? <progress aria-label={title} />
        : <progress aria-label={title} max={100} value={pct} />}
      {detail && <div className="meta">{detail}</div>}
    </div>
  );
}

/** Live search and ranking progress while a job search runs. Renders nothing otherwise. */
export function JobSearchProgress() {
  const [st, setSt] = useState<SearchProgress | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let alive = true;
    const load = () => get<SearchProgress>("/api/jobsearch").then((s) => { if (alive) { setSt(s); setNow(Date.now()); } }).catch(() => {});
    load();
    const t = setInterval(load, 3000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  if (!st) return null;
  const p = st.progress;
  const minutes = st.startedAt ? Math.max(0, Math.round((now - new Date(st.startedAt).getTime()) / 60_000)) : null;
  const searching = !p || p.phase === "search";
  const found = p?.search.found ?? 0;
  return <>
    {st.searchSources?.length ? <details className="search-sources"><summary>Search sources ({st.searchSources.length})</summary><ul>{st.searchSources.map((source) => <li key={source.id}><strong>{source.id}</strong>: {source.status} · {source.received} received · {source.accepted} accepted{source.checkedAt ? ` · checked ${new Date(source.checkedAt).toLocaleString()}` : ""}{source.error ? ` · ${source.error}` : ""}</li>)}</ul></details> : null}
    {st.status === "running" && <section className="search-progress" aria-live="polite" aria-label="Job search progress">
      {st.mode !== "rank" && <ProgressRow title="Searching" state={searching ? "active" : "done"} bar={p?.search ?? { done: 0, total: null, label: "" }}
        detail={p ? [p.search.label, `${found} new posting${found === 1 ? "" : "s"} found`].filter(Boolean).join(" · ") : ""} />}
      {st.mode !== "default" && <ProgressRow title="Ranking" state={searching ? "waiting" : "active"} bar={p?.rank ?? { done: 0, total: null, label: "" }}
        detail={searching ? (p?.rank.total ? `${p.rank.total} posting${p.rank.total === 1 ? "" : "s"} will be ranked` : "") : p?.rank.label ?? ""} />}
      {minutes != null && minutes > 0 && <div className="meta">Running for {minutes} min.</div>}
    </section>}
  </>;
}

const RETRYABLE_DRAFTS = ["draft_failed", "skipped", "ready", "needs_you", "failed"];

function DraftRetry({ item, onRetry }: { item: Item; onRetry: (date: string) => void }) {
  const [chosen, setChosen] = useState<string>();
  const options = item.grad_retry?.options ?? [DEFAULT_GRADUATION, ...GRAD_ALTERNATIVES];
  const current = item.grad_override ?? DEFAULT_GRADUATION;
  const preferred = chosen ?? current;
  const date = options.includes(preferred) ? preferred : "";
  if (!options.length) return <span className="meta" title={item.grad_retry?.window ?? undefined}>No graduation date fits the posting</span>;
  return <div className="draft-retry row gap">
    <label className="meta">Graduation date <select value={date} onChange={(event) => setChosen(event.target.value)}>
      {!date && <option value="" disabled>Choose a date</option>}
      {options.map((option) => <option key={option} value={option}>{option}{option === DEFAULT_GRADUATION ? " (default)" : ""}</option>)}
    </select></label>
    <button className="small" disabled={!date} onClick={() => onRetry(date)}>{item.status === "draft_failed" || item.status === "skipped" ? "Retry draft" : "Redraft docs"}</button>
  </div>;
}

export function ApplyQueue({ refresh, onChange, selectedId, reviewAnswers = false, onDetail }: { refresh: number; onChange: () => void; selectedId?: string | null; reviewAnswers?: boolean; onDetail?: (job: DetailJob) => void }) {
  const [tick, setTick] = useState(0);
  const { data, error, reload } = useData<{ items: Item[]; profileIsExample: boolean }>("/api/apply/queue", refresh + tick, 5000);
  const [showLog, setShowLog] = useState<number | null>(null);
  const [answersId, setAnswersId] = useState<string | null>(reviewAnswers ? selectedId ?? null : null);
  useEffect(() => { if (reviewAnswers) setAnswersId(selectedId ?? null); }, [reviewAnswers, selectedId]);
  const [showDone, setShowDone] = useState(false);
  useEffect(() => desktop?.on("apply-progress", () => reload()), [reload]);
  const hasSelection = !!selectedId && !!data?.items.some((item) => String(item.id) === selectedId);
  useEffect(() => {
    if (!hasSelection) return;
    const row = document.getElementById(`application:${selectedId}`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [hasSelection, selectedId]);

  const bump = () => { setTick((t) => t + 1); onChange(); };
  const [actionError, setActionError] = useState<string | null>(null);
  const act = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try { await action(); bump(); }
    catch (e) { setActionError((e as Error).message); }
  };
  const open = (it: Item) => {
    const tab = desktop ? null : window.open("about:blank", "_blank");
    if (!desktop && !tab) { setActionError("The browser blocked the new tab. Allow pop-ups to open the application."); return; }
    if (tab) tab.opener = null;
    void act(async () => {
    try {
    if (desktop) {
      const result = await desktop.apply.open(it.id);
      if (result && !result.ok) throw new Error(result.error ?? "Could not open the application.");
      return;
    }
    const result = await get<{ url?: string; status?: string }>(`/api/apply/${it.id}/open-url`);
    if (result.status === "closed") throw new Error("The employer has closed this posting.");
    if (!result.url) throw new Error("No application destination is available.");
    if (tab) tab.location.href = result.url;
    } catch (error) { tab?.close(); throw error; }
    });
  };
  const recent = (i: Item) => Date.now() - Date.parse(i.updated_at.replace(" ", "T") + "Z") < 3 * 86_400_000;
  // Skipped drafts stay visible for 3 days so the reason is never missed.
  const hidden = (i: Item) => i.status === "submitted" || (i.status === "skipped" && !recent(i) && !i.grad_retry?.showSkipped);
  const items = (data?.items ?? []).filter((i) => showDone || String(i.id) === selectedId || !hidden(i));
  const doneCount = (data?.items ?? []).filter(hidden).length;

  return (
    <Card title="Applications" className="jobs-applications" extra={
      <span className="row gap">
        <button className="small" onClick={async () => { await act(async () => { const result = await send<{ added: number }>("/api/apply/import-drafted"); alert(result.added ? `Imported ${result.added} drafted application(s).` : "Nothing new to import."); }); }}>Import drafted</button>
      </span>
    }>
      <ErrorLine error={error ?? actionError} />
      {data?.profileIsExample && <div className="banner warn">Using the example applicant profile. Add your details in <a href="#/jobs?view=profile">Application profile</a> to enable autofill.</div>}
      {!desktop && <div className="banner warn">Filling and submitting needs the desktop app.</div>}
      {!items.length ? <Empty>Applications you start appear here.</Empty> : (
        <ul className="apply-list">
          {items.map((it) => (
            <li key={it.id} id={`application:${it.id}`} tabIndex={-1} className={`apply-row st-${it.status}${answersId === String(it.id) ? " show-answers" : ""}`}>
              <div className="grow">
                <div className="title">{it.company} <span className="muted">· {it.title}</span></div>
                <div className="meta row gap">
                  <span className={`chip st-${it.status}`}>{LABEL[it.status] ?? it.status}</span>
                  <span className="chip">{ATS[it.ats] ?? it.ats}</span>
                  {!!it.employer_count && <span className="chip" title="Other roles at this employer that you applied to or are preparing. Just so you know: you can still draft and apply.">{it.employer_count} other {it.employer_count === 1 ? "role" : "roles"} at {it.company}</span>}
                  {it.grad_override && <span className="chip warn" title="Graduation date stated for this application only">Grad: {it.grad_override}</span>}
                  {it.fit_score != null && <span className={`score ${it.fit_score >= 75 ? "hi" : it.fit_score >= 60 ? "mid" : "lo"}`}>{it.fit_score}</span>}
                  <span>{ago(it.updated_at.replace(" ", "T") + "Z")}</span>
                  <button className="link" onClick={() => setShowLog(showLog === it.id ? null : it.id)}>{showLog === it.id ? "hide log" : "log"}</button>
                </div>
                {(it.location || it.pay || it.verdict) && <div className="meta">{[it.verdict, it.location, it.pay].filter(Boolean).join(" · ")}</div>}
                {["ready", "needs_you", "filling"].includes(it.status) && (it.resume_doc || it.cover_doc) && <div className="apply-package row gap">
                  <span className="meta">Attach:</span>
                  {it.resume_doc && <DocFile path={it.resume_doc} label="Resume" />}
                  {it.cover_doc && <DocFile path={it.cover_doc} label="Cover letter" />}
                  {it.cl_txt && <button className="small" onClick={async () => {
                    const r = await fetch(`/api/apply/${it.id}/payload`).then((x) => x.json()).catch(() => null);
                    const text = r?.coverLetterText;
                    if (text) await navigator.clipboard.writeText(text);
                  }}>Copy letter text</button>}
                </div>}
                {it.note && <div className={`meta note${it.status === "skipped" ? " skip-reason" : ""}`}>{it.status === "skipped" ? "Not drafted: " : ""}{it.note}</div>}
                {["queued", "drafting"].includes(it.status) && <div className="meta"><span className="spinner" aria-hidden /> {it.status === "queued" ? "Waiting for the drafter" : "Writing a tailored resume and cover letter"}…</div>}
                {showLog === it.id && <pre className="log">{it.log || "(empty)"}</pre>}
              </div>
              <div className="actions">
                {it.cv_pdf && <button className="small" onClick={() => openLink(`${location.origin}/api/apply/${it.id}/file/cv`)}>CV</button>}
                {it.cl_pdf && <button className="small" onClick={() => openLink(`${location.origin}/api/apply/${it.id}/file/cover_letter`)}>Letter</button>}
                {["opened", "queued", "drafting", "ready", "needs_you", "filling", "failed"].includes(it.status) && (
                  <button className="small primary" title="Open the employer's application page. Use Autofill there on each page." onClick={() => open(it)}>Open application</button>
                )}
                {["opened", "ready", "needs_you", "filling", "failed"].includes(it.status) && <button className="small" onClick={() => act(() => send(`/api/apply/${it.id}/submitted`))}>Mark submitted</button>}
                {it.status === "opened" && <button className="small" onClick={() => { askToNotify(); act(() => send("/api/apply/queue", { url: it.url, company: it.company, title: it.title, prepare: true })); }}>Draft docs</button>}
                {RETRYABLE_DRAFTS.includes(it.status) && <DraftRetry key={`${it.status}:${it.grad_override ?? "default"}`} item={it} onRetry={(date) => {
                  if (["ready", "needs_you"].includes(it.status) && !confirm(`Redraft the resume and cover letter for ${it.company} using ${date}?`)) return;
                  askToNotify();
                  void act(() => send(`/api/apply/${it.id}/redraft`, { grad_override: date === DEFAULT_GRADUATION ? null : date }));
                }} />}
                <button className="small" aria-expanded={answersId === String(it.id)} onClick={() => setAnswersId(answersId === String(it.id) ? null : String(it.id))}>Written answers</button>
                <button className="small" onClick={() => onDetail?.({ company: it.company, title: it.title, url: it.url, location: it.location, pay: it.pay, description: it.description, rank_note: it.rank_note })}>Details</button>
                <DeleteApplicationButton label={`${it.company} · ${it.title}`} disabled={it.status === "drafting" || it.status === "filling"} onDelete={async () => {
                  await send(`/api/apply/${it.id}`, undefined, "DELETE");
                  await desktop?.apply.close(it.id);
                  bump();
                }} />
              </div>
              {answersId === String(it.id) && <ApplicationAnswers key={it.id} applicationId={it.id} />}
            </li>
          ))}
        </ul>
      )}
      {doneCount > 0 && <button className="link" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide" : "Show"} {doneCount} submitted/skipped</button>}
    </Card>
  );
}

type Suggestion = { emailId: string; company: string; role: string; from: string; subject: string; date: string; currentStatus: string; suggestedStatus: string; reason: string };

/** Status changes spotted in job emails (rejections, interview invites, offers), applied with one click. */
export function StatusSuggestions({ refresh, onChange }: { refresh: number; onChange: () => void }) {
  const [tick, setTick] = useState(0);
  const { data, error } = useData<Suggestion[]>("/api/apply/status-suggestions", refresh + tick, 5 * 60_000);
  if (!data?.length && !error) return null;
  const act = async (s: Suggestion, kind: "apply" | "dismiss") => {
    await send(`/api/apply/status-suggestions/${kind}`, s);
    setTick((t) => t + 1);
    if (kind === "apply") onChange();
  };
  return (
    <Card title="Status updates from email" extra={<span className="count">{data?.length ?? 0}</span>}>
      <ErrorLine error={error} />
      <ul className="apply-list">
        {data?.map((s) => (
          <li key={s.emailId} className="apply-row">
            <div className="grow">
              <div className="title">{s.company} <span className="muted">· {s.role}</span></div>
              <div className="meta"><span className="chip">{s.currentStatus}</span> → <span className={`chip st-${s.suggestedStatus}`}>{s.suggestedStatus}</span> · “{s.subject}” · {ago(s.date)}</div>
            </div>
            <div className="actions">
              <button className="small primary" onClick={() => act(s, "apply")}>Update tracker</button>
              <button className="small" onClick={() => act(s, "dismiss")}>Dismiss</button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
