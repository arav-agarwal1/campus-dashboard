import { existsSync } from "node:fs";
import { join } from "node:path";
import { config, ROOT } from "./config";
import { fetchCanvasFeed } from "./connectors/canvas";
import { accounts, clientKind, gapi, schoolForwardingCount } from "./connectors/google";
import { readRanked, readTracker } from "./connectors/jobs";
import { MailAccessError, readSchoolInbox } from "./connectors/applemail";

export type Check = {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail" | "todo";
  detail: string;
  fix?: string;
};

export const SERVICE_LABEL = "com.example.college-dashboard";

async function safe(id: string, label: string, fn: () => Promise<Omit<Check, "id" | "label">>): Promise<Check> {
  try { return { id, label, ...(await fn()) }; }
  catch (e) { return { id, label, status: "fail", detail: (e as Error).message }; }
}

export async function runChecks(opts: { includeService?: boolean } = {}): Promise<Check[]> {
  const checks: Promise<Check>[] = [];

  checks.push(safe("env", ".env file", async () => existsSync(join(ROOT, ".env"))
    ? { status: "ok", detail: "Found" }
    : { status: "fail", detail: "Missing", fix: "cp .env.example .env" }));

  checks.push(safe("canvas-feed", "Canvas calendar feed", async () => {
    if (!config.canvasIcsUrl) return { status: "todo", detail: "CANVAS_ICS_URL is empty", fix: "SETUP.md step 2: Canvas → Calendar → Calendar Feed, paste into .env" };
    const evs = await fetchCanvasFeed();
    const upcoming = evs.filter((e) => e.kind === "assignment" && e.start >= new Date().toISOString().slice(0, 10));
    const courses = [...new Set(evs.map((e) => e.course).filter(Boolean))];
    return { status: "ok", detail: `${evs.length} items, ${upcoming.length} upcoming assignments; courses: ${courses.join(", ") || "none detected"}` };
  }));

  checks.push(safe("canvas-token", "Canvas API token (optional)", async () => {
    if (!config.canvasToken && config.canvasTokenBlocked)
      return { status: "ok", detail: "Not available: your school has personal Canvas tokens turned off. Due dates and class events come from the calendar feed." };
    if (!config.canvasToken) return { status: "warn", detail: "Not set. Due dates still work through the feed; grades, announcements and files need a token.", fix: "SETUP.md step 3" };
    const res = await fetch(`${config.canvasBaseUrl}/api/v1/users/self`, { headers: { authorization: `Bearer ${config.canvasToken}` } });
    if (!res.ok) return { status: "fail", detail: `Canvas API returned HTTP ${res.status}`, fix: "Regenerate the token in Canvas → Account → Settings" };
    const me = await res.json() as any;
    return { status: "ok", detail: `Authenticated as ${me.name}` };
  }));

  checks.push(safe("google-client", "Google OAuth client", async () => {
    const kind = clientKind();
    if (!kind) return { status: "todo", detail: "secrets/google-oauth-client.json not found", fix: "SETUP.md step 4" };
    if (kind === "web") return { status: "warn", detail: "This is a Web client. Add http://127.0.0.1:" + config.port + "/api/google/callback as an authorized redirect URI, or create a Desktop app client instead." };
    return { status: "ok", detail: "Desktop client found" };
  }));

  const accts = accounts();
  if (!accts.length) {
    checks.push(Promise.resolve({ id: "google-accounts", label: "Google accounts", status: "todo", detail: "No accounts connected", fix: "Dashboard → Setup → Connect Google account" } as Check));
  }
  for (const a of accts) {
    checks.push(safe(`google:${a.email}`, `Google: ${a.email}`, async () => {
      const problems: string[] = [];
      const ok: string[] = [];
      const probe = async (name: string, url: string) => {
        try { await gapi(a.email, url); ok.push(name); } catch (e) { problems.push(`${name}: ${(e as Error).message}`); }
      };
      await probe("Calendar", "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1");
      await probe("Gmail", "https://gmail.googleapis.com/gmail/v1/users/me/profile");
      await probe("Drive", "https://www.googleapis.com/drive/v3/about?fields=user");
      return problems.length
        ? { status: "fail", detail: problems.join(" · "), fix: "Enable the missing API in Google Cloud → APIs & Services → Library, or reconnect the account" }
        : { status: "ok", detail: ok.join(", ") + " working" };
    }));
  }

  checks.push(safe("school-mail", "School inbox (Apple Mail)", async () => {
    try {
      const { rows } = readSchoolInbox(7, 500);
      return { status: "ok", detail: `${rows.length} messages in the last 7 days, ${rows.filter((r) => !r.read).length} unread` };
    } catch (e) {
      if (e instanceof MailAccessError) return { status: "todo", detail: e.message, fix: "SETUP.md step 7" };
      throw e;
    }
  }));

  // Canvas emails the school address; once the school inbox is readable, forwarding to Gmail is unnecessary.
  let schoolMailOk = false;
  try { readSchoolInbox(1, 1); schoolMailOk = true; } catch {}
  if (!schoolMailOk) checks.push(safe("canvas-mail", "Canvas notifications → Gmail", async () => {
    const personal = accts.find((a) => /@(gmail|googlemail)\.com$/i.test(a.email)) ?? accts[0];
    if (!personal) return { status: "todo", detail: "Connect a Google account first, then this can be checked" };
    const n = await schoolForwardingCount(personal.email, config.schoolEmail);
    return n > 0
      ? { status: "ok", detail: `${n}+ Canvas/school messages reached ${personal.email} in the last 7 days` }
      : { status: "todo", detail: `No Canvas notification mail in ${personal.email} in the last 7 days`, fix: "SETUP.md step 1" };
  }));

  checks.push(safe("job-repo", "Job search workspace", async () => {
    if (!existsSync(config.jobSearchDir)) return { status: "fail", detail: `${config.jobSearchDir} not found`, fix: "Set JOB_SEARCH_DIR in .env" };
    const { apps } = readTracker();
    const ranked = readRanked();
    return { status: "ok", detail: `${apps.length} tracked applications, ${ranked.length} scraped postings` };
  }));

  if (opts.includeService) {
    checks.push(safe("service", "Always-on service (launchd)", async () => {
      const uid = process.getuid?.() ?? 501;
      const p = Bun.spawnSync(["launchctl", "print", `gui/${uid}/${SERVICE_LABEL}`]);
      return p.exitCode === 0
        ? { status: "ok", detail: "Installed and loaded" }
        : { status: "todo", detail: "Not installed", fix: "bun run service:install (SETUP.md step 7c)" };
    }));
    checks.push(safe("server", "Dashboard server", async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${config.port}/api/health`, { signal: AbortSignal.timeout(2000) });
        return r.ok ? { status: "ok", detail: `Running at http://localhost:${config.port}` } : { status: "fail", detail: `HTTP ${r.status}` };
      } catch {
        return { status: "warn", detail: "Not running", fix: "bun run start" };
      }
    }));
  }

  return Promise.all(checks);
}
