import { useState } from "react";
import { useData } from "./api";
import { desktop, openLink } from "./desktop";
import { Card, Empty, ErrorLine, send } from "./ui";

type Doc = { company: string; role: string; status: string; date: string; folder: string; resume: string | null; cover: string | null };

const pdfUrl = (path: string) => `${location.origin}/api/documents/pdf?${new URLSearchParams({ path })}`;

/** One PDF: click to open, drag into a file-upload field, or reveal in Finder. */
export function DocFile({ path, label }: { path: string; label: string }) {
  return <span className="doc-file">
    <a href={pdfUrl(path)} draggable={!!desktop} title={desktop ? "Click to open · drag onto an upload field to attach" : "Open PDF"}
      onDragStart={(event) => { if (!desktop) return; event.preventDefault(); desktop.files.drag(path); }}
      onClick={(event) => { event.preventDefault(); openLink(pdfUrl(path)); }}>📄 {label}</a>
    <button className="small icon" title="Show in Finder" onClick={() => send("/api/documents/reveal", { path })}>⌕</button>
  </span>;
}

export function DocumentsList({ refresh, compact = false, initialQuery = "" }: { refresh: number; compact?: boolean; initialQuery?: string }) {
  const { data, error } = useData<{ dir: string; docs: Doc[] }>("/api/documents", refresh);
  const [query, setQuery] = useState(initialQuery);
  const [limit, setLimit] = useState(compact ? 8 : 25);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const docs = (data?.docs ?? [])
    .filter((d) => words.every((w) => `${d.company} ${d.role} ${d.status}`.toLowerCase().includes(w)))
    .sort((a, b) => (a.company === "General" ? -1 : b.company === "General" ? 1 : b.date.localeCompare(a.date)));
  return <div className={`documents ${compact ? "compact" : ""}`}>
    <div className="row gap">
      <input type="search" className="job-search" placeholder="Find a resume or cover letter" value={query} autoFocus={compact} onChange={(e) => { setQuery(e.target.value); setLimit(compact ? 8 : 25); }} />
      <button className="small" onClick={() => send("/api/documents/reveal", { path: "library" })}>Open folder</button>
    </div>
    <ErrorLine error={error} />
    {!docs.length ? <Empty>{data ? "No matching documents." : "Loading…"}</Empty> : <ul className="list">
      {docs.slice(0, limit).map((d) => <li key={d.folder} className="doc-row">
        <div className="grow"><div className="title">{d.company}</div><div className="meta">{[d.role, d.status].filter(Boolean).join(" · ")}</div></div>
        {d.resume && <DocFile path={d.resume} label="Resume" />}
        {d.cover && <DocFile path={d.cover} label="Cover letter" />}
      </li>)}
    </ul>}
    {docs.length > limit && <button className="small" onClick={() => setLimit(limit + 25)}>Show more</button>}
    {desktop && !compact && <p className="meta">Drag a file onto any upload box to attach it. PDFs live in {data?.dir}; build files are tucked into hidden .build folders.</p>}
  </div>;
}

export function DocumentsCard({ refresh }: { refresh: number }) {
  return <Card title="Resumes and cover letters" className="documents-card"><DocumentsList refresh={refresh} /></Card>;
}
