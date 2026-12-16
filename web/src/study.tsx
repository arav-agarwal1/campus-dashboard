import { useEffect, useRef, useState } from "react";
import "./study.css";

type Question = { id: string; prompt: string; answer: string };
type Result = "correct" | "missed";
type Session = { questions: Question[]; queue: string[]; results: Record<string, Result>; revealed: boolean; response: string; seconds: number; running: boolean; questionSeconds?: number; flagged?: string[] };
type Material = { id: string; name: string; url: string | null; kind: "bank" | "drive" };
type Props = { courseCode: string; initialNotes: string; materials: Material[]; saveNotes: (notes: string) => Promise<void>; selectMaterial: (material: Material, open: boolean) => void };

const emptySession = (): Session => ({ questions: [], queue: [], results: {}, revealed: false, response: "", seconds: 0, running: false });
function read<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const LAST_COURSE = "dashboard-last-study-course";
export const lastStudyCourse = () => read<string | null>(LAST_COURSE, null);

function drivePreview(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "drive.google.com") return null;
    const id = url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1];
    return id ? `https://drive.google.com/file/d/${id}/preview` : null;
  } catch { return null; }
}

/** Course-scoped notes and an entirely local, resumable self-check session. */
export function StudyPanel({ courseCode, initialNotes, materials, saveNotes, selectMaterial }: Props) {
  const key = `study-session:${courseCode}`;
  const notesKey = `study-notes:${courseCode}`;
  const [notes, setNotes] = useState(() => read(notesKey, initialNotes));
  const [session, setSession] = useState<Session>(() => read(key, emptySession()));
  const [status, setStatus] = useState("Saved");
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [importText, setImportText] = useState("");
  const [materialQuery, setMaterialQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(() => read(`${key}:preview`, null));
  const preview = materials.find((file) => file.id === previewId);
  const matchedMaterials = materials.filter((file) => file.name.toLowerCase().includes(materialQuery.trim().toLowerCase()));
  const saveRef = useRef(saveNotes);
  const latestNotes = useRef(notes);
  const savedNotes = useRef(initialNotes);
  const inFlight = useRef(false);
  saveRef.current = saveNotes;
  latestNotes.current = notes;

  useEffect(() => { write(LAST_COURSE, courseCode); }, [courseCode]);
  useEffect(() => { write(`${key}:preview`, previewId); }, [key, previewId]);
  useEffect(() => {
    if (!write(key, session)) setStatus("Local storage unavailable");
  }, [key, session]);
  useEffect(() => {
    if (!session.running || !session.queue.length) return;
    const timer = window.setInterval(() => setSession(current => ({
      ...current, seconds: current.seconds + 1, questionSeconds: (current.questionSeconds ?? 0) + 1,
    })), 1000);
    return () => clearInterval(timer);
  }, [session.running, session.queue.length]);
  useEffect(() => {
    if (!write(notesKey, notes)) { setStatus("Local storage unavailable"); return; }
    if (notes === savedNotes.current) { localStorage.removeItem(notesKey); setStatus("Saved"); return; }
    setStatus("Saving…");
    const timer = window.setTimeout(async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      let value = latestNotes.current;
      try {
        do {
          value = latestNotes.current;
          await saveRef.current(value);
          savedNotes.current = value;
        } while (value !== latestNotes.current);
        localStorage.removeItem(notesKey);
        setStatus("Saved");
      } catch { setStatus("Saved locally; sync failed. Edit notes to retry."); }
      finally { inFlight.current = false; }
    }, 700);
    return () => clearTimeout(timer);
  }, [notes, notesKey]);

  const current = session.questions.find(question => question.id === session.queue[0]);
  const done = Object.keys(session.results).length;
  const missed = Object.values(session.results).filter(result => result === "missed").length;
  function addQuestions(items: { prompt: string; answer: string }[]) {
    const added = items.filter(item => item.prompt.trim() && item.answer.trim()).slice(0, Math.max(0, 400 - session.questions.length)).map(item => ({
      prompt: item.prompt.trim().slice(0, 4000), answer: item.answer.trim().slice(0, 8000),
      id: crypto.randomUUID(),
    }));
    if (!added.length) return;
    setSession(s => ({ ...s, questions: [...s.questions, ...added], queue: [...s.queue, ...added.map(q => q.id)] }));
  }
  function mark(result: Result) {
    if (!current) return;
    setSession(s => ({ ...s, queue: s.queue.slice(1), results: { ...s.results, [current.id]: result }, revealed: false, response: "",
      questionSeconds: 0, running: s.queue.length > 1 && s.running }));
  }
  function reviewMissed() {
    setSession(s => {
      const ids = s.questions.filter(q => s.results[q.id] === "missed").map(q => q.id);
      const results = { ...s.results };
      ids.forEach(id => delete results[id]);
      return { ...s, queue: ids, results, revealed: false, response: "", questionSeconds: 0, running: false };
    });
  }
  function reviewFlagged() {
    setSession(s => ({ ...s, queue: s.questions.filter(q => s.flagged?.includes(q.id)).map(q => q.id),
      revealed: false, response: "", questionSeconds: 0, running: false }));
  }

  return <section className="study-panel" aria-label="Study workspace">
    <div className="study-main">
      <div className="card study-practice">
        <div className="study-heading"><div><h2>Practice</h2><p className="meta">Work through one question at a time and check your own answer.</p></div>
          <span className="study-clock" aria-label={`Active study time ${time(session.seconds)}`}>{time(session.seconds)}</span></div>
        <div className="study-progress"><span>{done} checked · {session.queue.length} remaining · {missed} missed</span>
          <button className="small" disabled={!session.queue.length} onClick={() => setSession(s => ({ ...s, running: !s.running }))}>{session.running ? "Pause timer" : "Start timer"}</button></div>
        {current ? <div className="study-question">
          <div className="row gap"><span className="meta">Question time {time(session.questionSeconds ?? 0)}</span>
            <button type="button" className="small" aria-pressed={session.flagged?.includes(current.id) ?? false} onClick={() => setSession(s => {
              const flags = new Set(s.flagged);
              if (flags.has(current.id)) flags.delete(current.id); else flags.add(current.id);
              return { ...s, flagged: [...flags] };
            })}>{session.flagged?.includes(current.id) ? "Remove time flag" : "Flag for review"}</button></div>
          <h3>{current.prompt}</h3>
          <label>Your answer<textarea rows={3} value={session.response} onChange={e => setSession(s => ({ ...s, response: e.target.value }))} placeholder="Write or think through your answer" /></label>
          {!session.revealed ? <button className="primary" onClick={() => setSession(s => ({ ...s, revealed: true }))}>Reveal answer</button> : <>
            <div className="study-answer"><b>Answer</b><p>{current.answer}</p></div>
            <div className="row gap"><button onClick={() => mark("missed")}>Review again</button><button className="primary" onClick={() => mark("correct")}>Got it</button></div>
          </>}
        </div> : <p className="meta">{session.questions.length ? "Practice complete. Review missed questions or add more." : "Add a question below to begin."}</p>}
        {missed > 0 && !session.queue.length && <button onClick={reviewMissed}>Review {missed} missed</button>}
        {!!session.flagged?.length && !session.queue.length && <button onClick={reviewFlagged}>Review {session.flagged.length} flagged</button>}
        {session.questions.length > 0 && <button className="small study-reset" onClick={() => { if (confirm("Clear all practice questions and progress for this course?")) setSession(emptySession()); }}>Clear practice</button>}
        <details className="study-add"><summary>Add practice questions</summary>
          <label>Question<textarea rows={2} maxLength={4000} value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
          <label>Answer<textarea rows={2} maxLength={8000} value={answer} onChange={e => setAnswer(e.target.value)} /></label>
          <button disabled={!prompt.trim() || !answer.trim()} onClick={() => { addQuestions([{ prompt, answer }]); setPrompt(""); setAnswer(""); }}>Add question</button>
          <label>Import questions <small>One question and answer per line, separated by a tab.</small><textarea rows={3} value={importText} onChange={e => setImportText(e.target.value)} placeholder={"Question\tAnswer"} /></label>
          <button disabled={!importText.split("\n").some(line => line.includes("\t") && line.split("\t").every(part => part.trim()))} onClick={() => {
            const items = importText.split("\n").map(line => { const [question, ...rest] = line.split("\t"); return { prompt: question ?? "", answer: rest.join("\t") }; });
            addQuestions(items); setImportText("");
          }}>Import questions</button>
        </details>
      </div>
      <div className="card study-notes"><div className="study-heading"><h2>Notes</h2><span className="meta" role="status">{status}</span></div>
        <label className="study-label">Course notes<textarea rows={8} maxLength={12000} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Capture ideas, questions, and what to study next." /></label>
      </div>
    </div>
    <aside className="card study-materials"><h2>Materials</h2>
      {preview && drivePreview(preview.url) && <div className="study-preview">
        <div className="row gap"><strong>{preview.name}</strong><button className="small" onClick={() => setPreviewId(null)}>Close preview</button></div>
        <iframe title={preview.name} src={drivePreview(preview.url)!} referrerPolicy="no-referrer" loading="lazy" />
      </div>}
      {materials.length ? <>
        <input type="search" aria-label="Search course materials" placeholder="Search materials" value={materialQuery} onChange={(e) => setMaterialQuery(e.target.value)} />
        {!matchedMaterials.length && <p className="meta">No materials match that search.</p>}
        <ul>{matchedMaterials.map((file) => <li key={`${file.kind}:${file.id}`} className="row gap">
          {file.url ? <button className="link assignment-link" onClick={() => selectMaterial(file, true)}>{file.name}</button> : <span>{file.name}</span>}
          {drivePreview(file.url) && <button className="small" onClick={() => { setPreviewId(file.id); selectMaterial(file, false); }}>Preview</button>}
        </li>)}</ul>
      </> : <p className="meta">No course materials available yet.</p>}
    </aside>
  </section>;
}
