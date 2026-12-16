import { useLayoutEffect, useState } from "react";
import { MONTHS, PROFILE_GROUPS, type EditableProfile, type ProfileValues } from "../../server/apply/profile-fields";
import type { ApprovedAnswer, DraftAnswer } from "../../server/apply/answer-bank";
import { useData } from "./api";
import { Card, Empty, ErrorLine, send } from "./ui";

export function ApplicationProfilePage({ refresh, onSave }: { refresh: number; onSave: () => void }) {
  useLayoutEffect(() => { window.scrollTo(0, 0); }, []);
  const profile = useData<EditableProfile>("/api/apply/profile", refresh);
  return <div className="jobs-page">
    <div className="page-head row">
      <div><h1>Application profile</h1><p className="sub">Manage the details used for job eligibility and form autofill.</p></div>
      <a className="button" href="#/jobs">Back to Jobs</a>
    </div>
    <Card title="Applicant details" className="profile-memory">
      <ErrorLine error={profile.error} />
      {profile.data && <ApplicantForm profile={profile.data} onSave={() => { profile.reload(); onSave(); }} />}
    </Card>
    <ApprovedAnswerBank refresh={refresh} />
  </div>;
}

function ApplicantForm({ profile, onSave }: { profile: EditableProfile; onSave: () => void }) {
  const [values, setValues] = useState<ProfileValues>(profile.values);
  const [revision, setRevision] = useState(profile.revision);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const set = (key: string, value: string | boolean) => setValues((previous) => ({ ...previous, [key]: value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await send<EditableProfile>("/api/apply/profile", { values, revision }, "PUT");
      setValues(saved.values);
      setRevision(saved.revision);
      setMessage("Applicant profile saved.");
      onSave();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  return <form className="memory-form applicant-form" onSubmit={submit}>
    {PROFILE_GROUPS.map(({ title, fields }) => <fieldset key={title} disabled={saving}>
      <legend>{title}</legend>
      {fields.map((field) => {
        const value = values[field.key];
        const selectValue = value === undefined || value === null ? "" : String(value);
        return <label key={field.key}>
          {field.label}
          {field.type === "boolean" ? <select required={field.required} value={selectValue} onChange={(event) => set(field.key, event.target.value === "" ? "" : event.target.value === "true")}>
            <option value="">Choose…</option><option value="true">Yes</option><option value="false">No</option>
          </select> : field.type === "month" ? <select value={MONTHS.find((month) => month.slice(0, 3).toLowerCase() === selectValue.slice(0, 3).toLowerCase()) ?? ""} onChange={(event) => set(field.key, event.target.value)}>
            <option value="">Choose a month</option>{MONTHS.map((month) => <option key={month}>{month}</option>)}
          </select> : <input
            type={field.type === "year" ? "text" : field.type ?? "text"}
            inputMode={field.type === "year" ? "numeric" : undefined}
            maxLength={field.type === "year" ? 4 : 300}
            required={field.required} readOnly={field.key === "email" && profile.emailOverride}
            value={selectValue} onChange={(event) => set(field.key, event.target.value)}
          />}
          {field.key === "email" && profile.emailOverride && <small className="meta">Managed by APPLY_EMAIL in your configuration.</small>}
        </label>;
      })}
    </fieldset>)}
    <ErrorLine error={error} />
    {message && <p role="status" className="meta">{message}</p>}
    <div className="row gap">
      <button className="primary" disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>
      {profile.revision !== revision && <button type="button" onClick={() => { setValues(profile.values); setRevision(profile.revision); setError(null); }}>Reload saved details</button>}
    </div>
  </form>;
}

type AnswerInput = Omit<ApprovedAnswer, "id"> & { id?: number };
const EMPTY: AnswerInput = { question: "", answer: "", company: "", role: "", reusable: false };

function AnswerEditor({ value, onSave, onCancel }: { value: AnswerInput; onSave: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = <K extends keyof AnswerInput>(key: K, value: AnswerInput[K]) => setDraft((previous) => ({ ...previous, [key]: value }));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const path = draft.id == null ? "/api/apply/answer-bank" : `/api/apply/answer-bank/${draft.id}`;
      await send(path, draft, draft.id == null ? "POST" : "PUT");
      onSave();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  return <form className="memory-form" onSubmit={save}>
    <fieldset disabled={saving}>
      <label className="memory-wide">Question<textarea rows={2} required maxLength={1000} value={draft.question} onChange={(event) => change("question", event.target.value)} /></label>
      <label className="memory-wide">Approved answer<textarea rows={5} required maxLength={6000} value={draft.answer} onChange={(event) => change("answer", event.target.value)} /></label>
      <label>Company<input value={draft.company} maxLength={150} onChange={(event) => change("company", event.target.value)} placeholder="Any company" /></label>
      <label>Role<input value={draft.role} maxLength={200} onChange={(event) => change("role", event.target.value)} placeholder="Any role" /></label>
      <label className="toggle memory-wide"><input type="checkbox" checked={draft.reusable} onChange={(event) => change("reusable", event.target.checked)} />Reuse as written for matching questions</label>
      <p className="meta memory-wide">Scope answers about a specific employer or role. The dashboard can use related approved answers as writing examples.</p>
      <div className="memory-wide"><ErrorLine error={error} /></div>
      <div className="row gap memory-wide"><button className="primary">{saving ? "Saving…" : "Approve and save"}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </fieldset>
  </form>;
}

function ApprovedAnswerBank({ refresh }: { refresh: number }) {
  const bank = useData<ApprovedAnswer[]>("/api/apply/answer-bank", refresh);
  const [editing, setEditing] = useState<AnswerInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function remove(entry: ApprovedAnswer) {
    if (!confirm("Delete this approved answer?")) return;
    setError(null);
    try { await send(`/api/apply/answer-bank/${entry.id}`, undefined, "DELETE"); bank.reload(); }
    catch (e) { setError((e as Error).message); }
  }
  return <Card title="Approved answers" className="profile-memory" extra={<button className="small" onClick={() => setEditing(EMPTY)} disabled={!!editing}>Add answer</button>}>
    <ErrorLine error={error ?? bank.error} />
    {editing && <AnswerEditor key={editing.id ?? "new"} value={editing} onCancel={() => setEditing(null)} onSave={() => { setEditing(null); bank.reload(); }} />}
    {bank.data?.length ? <ul className="list memory-list">{bank.data.map((entry) => <li key={entry.id}>
      <div className="grow"><b>{entry.question}</b><div className="meta">{[entry.company, entry.role, entry.reusable ? "Reuse as written" : "Writing example"].filter(Boolean).join(" · ")}</div><p className="written-answer">{entry.answer}</p></div>
      <div className="row gap"><button className="small" onClick={() => setEditing(entry)}>Edit</button><button className="small" onClick={() => remove(entry)}>Delete</button></div>
    </li>)}</ul> : <Empty>Approve written answers from an application or add one here.</Empty>}
  </Card>;
}

export function ApplicationAnswers({ applicationId }: { applicationId: number }) {
  const draft = useData<{ drafts: DraftAnswer[]; company: string; role: string }>(`/api/apply/${applicationId}/answers`, 0, 5000);
  const [editing, setEditing] = useState<AnswerInput | null>(null);
  const [message, setMessage] = useState("");
  return <section className="application-answers" aria-label="Written answers">
    <h3>Written answers</h3>
    <ErrorLine error={draft.error} />
    {draft.data?.drafts.length ? <ul className="list memory-list">{draft.data.drafts.map(({ question, answer }) => <li key={question}>
      <div className="grow"><b>{question}</b><p className="written-answer">{answer}</p></div>
      <div className="row gap">
        <button className="small" onClick={async () => {
          try { await navigator.clipboard.writeText(answer); setMessage("Answer copied."); }
          catch { setMessage("Clipboard unavailable. Select the answer and copy it manually."); }
        }}>Copy</button>
        <button className="small" onClick={() => setEditing({ question, answer, company: draft.data!.company, role: draft.data!.role, reusable: false })}>Edit and approve</button>
      </div>
    </li>)}</ul> : <Empty>Written answers appear here after autofill finds and answers a question.</Empty>}
    {editing && <AnswerEditor key={editing.question} value={editing} onCancel={() => setEditing(null)} onSave={() => { setEditing(null); setMessage("Saved to Approved answers."); }} />}
    {message && <p className="meta" role="status">{message}</p>}
  </section>;
}
