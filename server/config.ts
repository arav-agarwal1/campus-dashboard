import { join, resolve } from "node:path";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

export const ROOT = resolve(import.meta.dir, "..");

// Load .env from the project root even when started from another cwd (launchd, doctor).
const envPath = join(ROOT, ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^["']|["']$/g, "");
    if (process.env[m[1]] === undefined || process.env[m[1]] === "") process.env[m[1]] = value;
  }
}

const env = (k: string, d = "") => (process.env[k] ?? d).trim();

/** Set KEY=value in .env (replacing an existing line), keep the file owner-only, and update process.env. */
export function setEnvValue(key: string, value: string) {
  if (!/^[A-Z0-9_]+$/.test(key) || /[\r\n]/.test(value)) throw new Error("bad .env entry");
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").split("\n") : [];
  const i = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
  if (i >= 0) lines[i] = `${key}=${value}`; else lines.splice(lines.at(-1) === "" ? lines.length - 1 : lines.length, 0, `${key}=${value}`);
  writeFileSync(envPath, lines.join("\n"), { mode: 0o600 }); // mode applies when the file is created; chmod covers an existing one
  chmodSync(envPath, 0o600);
  process.env[key] = value;
}

const homeDir = homedir();
/** Expand a leading "~" so .env can say JOB_SEARCH_DIR=~/job-search. */
const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? join(homeDir, p.slice(1)) : p);
const fromRoot = (p: string) => resolve(ROOT, expandHome(p));
const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

/** Parse EMAIL_TAGS ("tag:regex;tag2:regex") into [tag, RegExp] pairs. Invalid entries are skipped. */
export function parseEmailTags(v: string): [string, RegExp][] {
  const out: [string, RegExp][] = [];
  for (const part of v.split(";")) {
    const i = part.indexOf(":");
    if (i < 1) continue;
    const tag = part.slice(0, i).trim().toLowerCase();
    try { out.push([tag, new RegExp(part.slice(i + 1).trim(), "i")]); } catch { /* bad regex: skip */ }
  }
  return out;
}

export const config = {
  port: Number(env("PORT", "4321")),
  canvasIcsUrl: env("CANVAS_ICS_URL"),
  canvasBaseUrl: env("CANVAS_BASE_URL", "https://canvas.example.edu").replace(/\/$/, ""),
  canvasToken: env("CANVAS_TOKEN"),
  /** Some schools gray out "New Access Token" for students; then the token check is informational only. */
  canvasTokenBlocked: env("CANVAS_TOKEN_BLOCKED") === "true",
  /** Your school address; its inbox is read from Apple Mail. */
  schoolEmail: env("SCHOOL_EMAIL"),
  /** Your school's Handshake host, e.g. https://example.joinhandshake.com. */
  handshakeUrl: env("HANDSHAKE_URL", "https://app.joinhandshake.com").replace(/\/$/, ""),
  /** Personal Outlook address, read from Apple Mail and screened like an important-only Gmail. */
  outlookEmail: env("OUTLOOK_EMAIL"),
  /** Address used on job applications and portal accounts. */
  applyEmail: env("APPLY_EMAIL") || env("SCHOOL_EMAIL"),
  /** Gmail accounts where only important mail is kept (no news, social, orders or app notifications). */
  importantOnly: list(env("GMAIL_IMPORTANT_ONLY").toLowerCase()),
  /** Extra inbox tags, e.g. EMAIL_TAGS="club:chess club|\bacm\b;work:acme corp". Checked after the built-in "jobs" rule. */
  emailTags: parseEmailTags(env("EMAIL_TAGS")),
  /** Seed list of this term's courses until the Canvas feed is connected (comma-separated). */
  currentCourses: list(env("CURRENT_COURSES")),
  /** Your school's course subject prefixes (comma- or space-separated), e.g. "CS, MATH, ECON". */
  courseSubjects: list(env("COURSE_SUBJECTS").replace(/\s+/g, ",")),
  /** Shared Drive folder of past study material, organised Academics/<SUBJECT>/<number>. */
  studyBankFolder: env("STUDY_BANK_FOLDER"),
  /**
   * Job-search workspace: the application tracker CSV, job_scraper/ state, cv/ and cover_letters/. The AI drafter runs inside it.
   * Created on first use; it can also be an existing checkout of an agent job-search framework.
   */
  jobSearchDir: fromRoot(env("JOB_SEARCH_DIR", "data/job-search")),
  /** Candidate profile (Markdown) that ranking and drafting read. See examples/profile.example.md. */
  profilePath: fromRoot(env("PROFILE_PATH", "examples/profile.example.md")),
  jobEmployerBoards: list(env("JOB_EMPLOYER_BOARDS", "greenhouse:cloudflare:Cloudflare,greenhouse:duolingo:Duolingo,greenhouse:anthropic:Anthropic,ashby:notion:Notion")),
  baseResume: env("APPLY_RESUME_PATH") ? fromRoot(env("APPLY_RESUME_PATH")) : null,
  /** Local signed-in CLIs used by the AI runner. No API keys are stored by the dashboard. */
  claudeBin: env("CLAUDE_BIN", join(homeDir, ".local", "bin", "claude")),
  codexBin: env("CODEX_BIN", "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
  aiProvider: env("AI_PROVIDER", "claude") === "openai" ? "openai" as const : "claude" as const,
  claudeModels: {
    draft: env("CLAUDE_DRAFT_MODEL", env("DRAFT_MODEL", "opus")),
    answer: env("CLAUDE_ANSWER_MODEL", env("ANSWER_MODEL", "sonnet")),
    search: env("CLAUDE_SEARCH_MODEL", env("SEARCH_MODEL", "haiku")),
    /** Scores postings against the full profile, the same judgement the drafter makes, so it needs more than the search model. */
    rank: env("CLAUDE_RANK_MODEL", "sonnet"),
  },
  openaiModels: {
    draft: env("OPENAI_DRAFT_MODEL", "gpt-5.6-sol"),
    answer: env("OPENAI_ANSWER_MODEL", "gpt-5.6-luna"),
    search: env("OPENAI_SEARCH_MODEL", "gpt-5.6-luna"),
    rank: env("OPENAI_RANK_MODEL", "gpt-5.6-luna"),
  },
  applicantFile: join(ROOT, "data", "applicant.json"),
  // Google app publishing status is "Testing": sign-ins expire after 7 days (see SETUP.md)
  googleTestingMode: env("GOOGLE_TESTING_MODE", "true") !== "false",
  googleClientFile: join(ROOT, "secrets", "google-oauth-client.json"),
  dbPath: join(ROOT, "data", "dashboard.sqlite"),
  distDir: join(ROOT, "dist"),
};

export const redirectUri = () => `http://127.0.0.1:${config.port}/api/google/callback`;
