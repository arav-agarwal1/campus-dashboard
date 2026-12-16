import { useEffect, useState } from "react";

type Message = { id: number; text: string; kind: "ok" | "bad" };
const listeners = new Set<(m: Message) => void>();
let nextId = 0;

/** Show a short status message at the top of the window (above any native browser or assistant view). */
export function toast(text: string, kind: Message["kind"] = "ok") {
  const message = { id: nextId++, text, kind };
  listeners.forEach((fn) => fn(message));
}

export function ToastHost() {
  const [message, setMessage] = useState<Message | null>(null);
  useEffect(() => {
    listeners.add(setMessage);
    return () => { listeners.delete(setMessage); };
  }, []);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), message.kind === "bad" ? 5000 : 2500);
    return () => clearTimeout(t);
  }, [message]);
  return <div className="status-toast-host" role="status" aria-live="polite">
    {message && <div key={message.id} className={`status-toast ${message.kind}`}>{message.text}</div>}
  </div>;
}
