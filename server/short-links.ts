import { readFileSync, writeFileSync, renameSync } from "node:fs";

/**
 * Some lists publish their apply links as short redirect links (go.vansh.nyc/1e). We read where each one points
 * (a single redirect response, never the destination page) so listings carry the employer's real link and can be
 * matched against the same job from other sources. Results are cached so each short link is resolved once.
 */
export type ShortLinkCache = Record<string, { url: string | null; at: string }>;

const RETRY_FAILED_AFTER_MS = 3 * 86_400_000;
export const shortLinkKey = (value: string) => { const url = new URL(value); return `${url.hostname}${url.pathname}`; };

export function loadShortLinks(file: string): ShortLinkCache {
  try { const value = JSON.parse(readFileSync(file, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
export function saveShortLinks(file: string, cache: ShortLinkCache) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(cache, null, 1)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * Returns short link -> employer URL for every link that could be resolved. At most `budget` new lookups run per call,
 * so one refresh stays quick; the rest resolve on later refreshes.
 */
export async function resolveShortLinks(links: string[], cache: ShortLinkCache, fetcher: typeof fetch, now: Date, signal?: AbortSignal, budget = 1200, concurrency = 16) {
  const resolved = new Map<string, string>();
  const todo: string[] = [];
  for (const link of new Set(links)) {
    let key: string;
    try { key = shortLinkKey(link); } catch { continue; }
    const entry = cache[key];
    if (entry?.url) resolved.set(link, entry.url);
    else if (!entry || now.getTime() - Date.parse(entry.at) > RETRY_FAILED_AFTER_MS) todo.push(link);
  }
  const queue = todo.slice(0, budget);
  async function worker() {
    for (let link = queue.shift(); link; link = queue.shift()) {
      signal?.throwIfAborted();
      const key = shortLinkKey(link);
      let target: string | null = null;
      try {
        const response = await fetcher(link.split("?")[0]!, { method: "HEAD", redirect: "manual",
          headers: { "user-agent": "CollegeDashboard/1.0 job discovery" },
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000) });
        const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
        if (location) {
          const url = new URL(location, link);
          if (/^https?:$/.test(url.protocol) && url.hostname !== new URL(link).hostname) target = url.toString();
        }
      } catch (error) { if (signal?.aborted) throw error; }
      cache[key] = { url: target, at: now.toISOString() };
      if (target) resolved.set(link, target);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return resolved;
}
