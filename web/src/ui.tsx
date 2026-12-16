import type React from "react";

export function Card({ title, extra, children, className = "" }: { title: string; extra?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      <header><h2>{title}</h2>{extra}</header>
      <div className="card-body">{children}</div>
    </section>
  );
}

export const Empty = ({ children }: { children: React.ReactNode }) => <div className="empty">{children}</div>;
export const ErrorLine = ({ error }: { error: string | null }) => (error ? <div className="error">Couldn't load: {error}</div> : null);

export async function send<T = any>(path: string, body?: unknown, method = "POST"): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-dashboard": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}
