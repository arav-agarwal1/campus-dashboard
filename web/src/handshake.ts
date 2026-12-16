import { desktop } from "./desktop";

const LAST_READ = "handshake.lastRead";
/** A read takes a few minutes, so a feed refresh repeats it only when the last one is older than this. */
export const HANDSHAKE_STALE_MS = 6 * 3_600_000;
export const HANDSHAKE_LOGIN = `${__SITE__.handshakeUrl}/login`;

export const handshakeLastRead = () => Number(localStorage.getItem(LAST_READ) ?? 0);
export const handshakeIsStale = () => Date.now() - handshakeLastRead() > HANDSHAKE_STALE_MS;
export const openHandshakeSignIn = () => (desktop ? desktop.open(HANDSHAKE_LOGIN) : window.open(HANDSHAKE_LOGIN, "_blank", "noopener"));

const post = (path: string, body: unknown) =>
  fetch(path, { method: "POST", headers: { "x-dashboard": "1", "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

/**
 * Read Handshake internship searches through the signed-in desktop session, then look up how each posting is applied to.
 * The server keeps every posting, whether it applies on the employer's site or through Handshake; the next feed refresh brings them in.
 */
export async function readHandshake(note: (message: string) => void): Promise<{ ok: boolean; message: string }> {
  if (!desktop) return { ok: false, message: "Handshake can only be read from the desktop app." };
  try {
    const plan = await (await fetch("/api/handshake/plan")).json() as { urls: string[]; detailQuery: string };
    let found = 0, kept = 0, pending: string[] = [];
    for (let i = 0; i < plan.urls.length; i++) {
      note(`Handshake: search ${i + 1} of ${plan.urls.length}…`);
      const page = await desktop.handshake.capture(plan.urls[i]);
      if (page.error) return { ok: false, message: `Handshake: ${page.error}` };
      if (page.signedIn === false) return { ok: false, message: "Handshake is signed out. Sign in from Setup, then read again." };
      const result = await post("/api/handshake/search", page) as { found: number; kept: number; needDetails: string[] };
      found += result.found; kept += result.kept; pending = result.needDetails;
    }
    let external = 0, only = 0;
    for (let i = 0; i < pending.length; i += 30) {
      note(`Handshake: checking how postings are applied to (${Math.min(i + 30, pending.length)} of ${pending.length})…`);
      const looked = await desktop.handshake.lookup(pending.slice(i, i + 30), plan.detailQuery);
      if (looked.error) return { ok: false, message: `Handshake: ${looked.error}` };
      if (looked.signedIn === false) return { ok: false, message: "Handshake is signed out. Sign in from Setup, then read again." };
      const result = await post("/api/handshake/details", { results: looked.results }) as { external: number; handshakeOnly: number };
      external += result.external; only += result.handshakeOnly;
    }
    localStorage.setItem(LAST_READ, String(Date.now()));
    return { ok: true, message: `Handshake: ${kept} internships from the last 30 days; ${external} new to check apply on the employer's site, ${only} apply through Handshake.` };
  } catch (error) { return { ok: false, message: `Handshake: ${String((error as Error).message ?? error)}` }; }
}
