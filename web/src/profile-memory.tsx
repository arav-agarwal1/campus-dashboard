import { useState } from "react";
import { relDay, useData } from "./api";
import { Card, Empty, ErrorLine } from "./ui";

const categories = { school: "School", project: "Project", role: "Role", club: "Club", preference: "Job preference" };
const sources = { manual: "Entered here", chatgpt: "ChatGPT", claude: "Claude" };
type Entry = {
  id?: string;
  updatedAt?: string;
  title: string;
  details: string;
  category: keyof typeof categories;
  source: keyof typeof sources;
  effectiveDate: string;
  active: boolean;
};

const blank: Entry = { title: "", details: "", category: "project", source: "manual", effectiveDate: "", active: true };
const importPrompt = "Summarize any confirmed school, project, job, club, or job-search preference updates about me from this chat or your memory. Give each update a short title, category, effective date if known, and factual details. Leave out guesses, sensitive details, and anything I have since corrected. I will review the updates before saving them in my College Dashboard.";

export function ProfileMemory() {
  const memory = useData<Entry[]>("/api/ai/profile", 0);
  const [draft, setDraft] = useState<Entry | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  const edit = (entry: Entry) => { setDraft(entry); setMessage(""); setSaveError(null); };
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => setDraft((prev) => prev && { ...prev, [key]: value });
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await fetch(`/api/ai/profile${draft.id ? `/${encodeURIComponent(draft.id)}` : ""}`, {
        method: draft.id ? "PUT" : "POST",
        headers: { "x-dashboard": "1", "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Could not save the profile update.");
      setDraft(null);
      setMessage("Profile update saved.");
      memory.reload();
    } catch (e) { setSaveError((e as Error).message); }
    finally { setSaving(false); }
  };

  return (
    <Card title="Profile memory" className="profile-memory" extra={<button className="small" disabled={!!draft} onClick={() => edit(blank)}>Add update</button>}>
      <p className="meta ai-note">Active entries inform job ranking and written application answers. Copy a prompt to gather updates from ChatGPT or Claude, then save the details you want to use here.</p>
      <button type="button" className="small" onClick={async () => {
        try { await navigator.clipboard.writeText(importPrompt); setMessage("Copied a prompt for ChatGPT or Claude."); }
        catch { setMessage("Clipboard unavailable. Ask ChatGPT or Claude for recent school and job-related updates, then paste them here."); }
      }}>Copy memory prompt</button>
      {message && <p className="meta" role="status">{message}</p>}
      <ErrorLine error={memory.error} />
      {draft && (
        <form className="memory-form" onSubmit={save}>
          <fieldset disabled={saving}>
            <label className="memory-wide">Title<input required maxLength={120} value={draft.title} onChange={(e) => update("title", e.target.value)} placeholder="New project, role, or club" /></label>
            <label>Category<select value={draft.category} onChange={(e) => update("category", e.target.value as Entry["category"])}>{Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label>Source<select value={draft.source} onChange={(e) => update("source", e.target.value as Entry["source"])}>{Object.entries(sources).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label>Effective date<input type="date" value={draft.effectiveDate} onChange={(e) => update("effectiveDate", e.target.value)} /></label>
            <label className="memory-wide">Details<textarea required maxLength={3000} rows={4} value={draft.details} onChange={(e) => update("details", e.target.value)} placeholder="What changed? Include your role, skills, or results when relevant." /></label>
            <label className="toggle memory-wide"><input type="checkbox" checked={draft.active} onChange={(e) => update("active", e.target.checked)} />Use in job ranking and written answers</label>
            {saveError && <div className="error memory-wide" role="alert">{saveError}</div>}
            <div className="row memory-wide"><button className="primary">{saving ? "Saving…" : "Save update"}</button><button type="button" onClick={() => setDraft(null)}>Cancel</button></div>
          </fieldset>
        </form>
      )}
      {memory.data?.length ? <ul className="list memory-list">{memory.data.map((entry) => (
        <li key={entry.id}>
          <div className="grow">
            <b>{entry.title}</b>
            <div className="meta">{[categories[entry.category], sources[entry.source], entry.effectiveDate ? `Effective ${entry.effectiveDate}` : null, entry.updatedAt ? `Updated ${relDay(entry.updatedAt)}` : null, entry.active ? null : "Inactive"].filter(Boolean).join(" · ")}</div>
            <p>{entry.details}</p>
          </div>
          <button className="small" disabled={saving} onClick={() => edit(entry)} aria-label={`Edit ${entry.title}`}>Edit</button>
        </li>
      ))}</ul> : memory.data && <Empty>No profile updates yet.</Empty>}
    </Card>
  );
}
