import { useEffect, useRef } from "react";

type TabApplication = { id: number; status: string; note: string };
export type Tab = {
  id: number; title: string; url: string; favicon: string | null; loading: boolean; blank: boolean;
  canGoBack: boolean; canGoForward: boolean; active: boolean; application?: TabApplication;
};
export type AutofillReport = {
  error?: string; filled: string[]; left: { label: string; required: boolean; type?: string; maxLength?: number; options?: string[] }[]; uploaded: string[];
  passwords: number; captcha: boolean; confirmation: boolean; application?: { id: number; company: string; title: string } | null;
};
export type AiProvider = "claude" | "openai";
type Result = { ok: boolean; error?: string } | undefined;

type DesktopAPI = {
  setSlot: (name: "browser" | "assistant", rect: { x: number; y: number; width: number; height: number } | null) => void;
  setOverlay: (left: number) => void;
  tabs: {
    list: () => Promise<Tab[]>; create: (url?: string) => Promise<number>; select: (id: number) => Promise<void>; close: (id: number) => Promise<void>;
    move: (id: number, to: number) => Promise<void>; reopen: () => Promise<void>;
  };
  handshake: { capture: (url: string) => Promise<{ error?: string; signedIn?: boolean; url?: string; title?: string; text?: string; responses?: unknown[] }>; lookup: (ids: string[], query: string) => Promise<{ error?: string; signedIn?: boolean; results?: Record<string, unknown> }> };
  nav: (action: "back" | "forward" | "reload" | "stop" | "go" | "external", url?: string) => Promise<void>;
  open: (url: string) => Promise<void>;
  assistant: { setProvider: (provider: AiProvider) => Promise<void>; compose: (text: string, provider: AiProvider) => Promise<Result>; home: (provider: AiProvider) => Promise<void> };
  capture: {
    shot: () => Promise<string | null>;
    copy: (dataUrl: string) => Promise<Result>;
    page: () => Promise<Result>;
    text: (template: string, provider: AiProvider) => Promise<Result>;
  };
  files: { drag: (path: string) => void };
  apply: { open: (id: number) => Promise<Result>; autofill: () => Promise<AutofillReport>; close: (id: number) => Promise<void> };
  on: (channel: string, fn: (payload: any) => void) => () => void;
};

/** Present only inside the College Dashboard desktop app. */
export const desktop: DesktopAPI | undefined = (window as any).desktop;

/** Report an element's on-screen rectangle so the app can place a native view over it. */
export function useSlot(name: "browser" | "assistant", active = true) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!desktop) return;
    const el = ref.current;
    if (!el || !active) { desktop.setSlot(name, null); return; }
    const report = () => {
      const r = el.getBoundingClientRect();
      desktop!.setSlot(name, { x: r.left, y: r.top, width: r.width, height: r.height });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    addEventListener("resize", report);
    return () => { ro.disconnect(); removeEventListener("resize", report); desktop!.setSlot(name, null); };
  }, [name, active]);
  return ref;
}

/** Open a link in the workspace browser when running as the desktop app, else a new browser tab. */
export function openLink(url: string) {
  if (desktop && /^https?:/i.test(url)) desktop.open(url);
  else window.open(url, "_blank", "noreferrer");
}

// Prompt templates for the assistant panel. Text is inserted into the message box; nothing is sent
// until you press Enter there, so it can be reviewed first.
export const TEMPLATES: { id: string; label: string; text: string }[] = [
  { id: "explain", label: "Explain step by step", text: "Walk me through this step by step. Explain the reasoning behind each step so I can solve similar problems on my own." },
  { id: "answer", label: "Answer only", text: "Give me just the final answer. No explanation or steps; if there are multiple parts, list each part's answer on its own line." },
  { id: "check", label: "Check my work", text: "Here's my work. Check it, point to exactly where any mistake is, and explain why it's wrong and how to fix it." },
  { id: "hint", label: "Hint only", text: "Give me a hint for the next step only. Don't solve the whole thing." },
  { id: "summarize", label: "Summarize reading", text: "Summarize this: the key ideas, definitions, and anything likely to show up on an exam." },
  { id: "practice", label: "Practice problems", text: "Make 5 practice problems like this one, increasing in difficulty, with worked solutions at the very end." },
  { id: "plan", label: "Plan this assignment", text: "Help me plan this assignment: break it into steps with time estimates, list what I need to know, and flag anything unclear in the instructions." },
  { id: "none", label: "No prompt (just attach)", text: "" },
];

const EMAIL_RULES = [
  "Write it as me. Rules: lead with the point; short sentences, plain language, no em dashes;",
  "no AI-sounding phrases (\"I hope this email finds you well\", \"passionate\", \"excited to leverage\");",
  "one idea per paragraph; one concrete next step at the end; don't restate details they already sent;",
  "don't invent facts, titles, dates or commitments (use [placeholders] instead).",
  "Give one complete sendable draft in a code block with a subject line, then a short 'check before sending' list of real risks only.",
].join(" ");

export function emailPrompt(m: { from: string; subject: string; date: string; body: string; account: string }) {
  return `Draft a reply to this email. ${EMAIL_RULES}\n\nReceived at ${m.account} on ${new Date(m.date).toLocaleString()}\nFrom: ${m.from}\nSubject: ${m.subject}\n"""\n${m.body}\n"""\n\nWhat I want to say: `;
}

export function assignmentPrompt(a: { title: string; course: string | null; start: string; url: string | null }) {
  return `${TEMPLATES.find((t) => t.id === "plan")!.text}\n\nAssignment: ${a.title}${a.course ? ` (${a.course})` : ""}\nDue: ${new Date(a.start).toLocaleString()}\n${a.url ? `Canvas: ${a.url}\n` : ""}I'll paste or capture the instructions next.`;
}
