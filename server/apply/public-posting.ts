import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";
import { gunzipSync } from "node:zlib";
import { postingText, titleScore } from "./apply-url";

const privateAddresses = new BlockList();
for (const [network, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) {
  privateAddresses.addSubnet(network, bits);
}

const maxBytes = 2_000_000;
const researchHeaders = { accept: "text/html,application/json", "accept-encoding": "identity", "user-agent": "CollegeDashboard/1.0 job posting reader" };

async function publicGet(value: string, signal: AbortSignal, redirects = 0): Promise<{ status: number; body: string; url: string } | null> {
  signal.throwIfAborted();
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname)) return null;
  // Use the checked address for the actual connection. Host and servername retain TLS and virtual-host checks.
  // DNS lookups ignore the abort signal, so race them against it: a stuck resolver must not hang the caller.
  const addresses = await new Promise<string[]>((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new Error("aborted"));
    signal.addEventListener("abort", stop, { once: true });
    resolve4(url.hostname).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
  if (!addresses.length || addresses.some((address) => privateAddresses.check(address))) return null;
  signal.throwIfAborted();
  const response = await new Promise<{ status: number; body: string; redirect?: string }>((resolve, reject) => {
    const outgoing = request({ hostname: addresses[0], servername: url.hostname, path: url.pathname + url.search, signal,
      agent: false, headers: { ...researchHeaders, host: url.hostname } }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      if (status !== 200) {
        incoming.destroy();
        resolve({ status, body: "", redirect: incoming.headers.location });
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) incoming.destroy(new Error("Posting exceeds the response size limit"));
        else chunks.push(chunk);
      });
      incoming.on("error", reject);
      incoming.on("end", () => {
        try {
          const raw = Buffer.concat(chunks);
          const body = incoming.headers["content-encoding"] === "gzip" ? gunzipSync(raw, { maxOutputLength: maxBytes }) : raw;
          resolve({ status, body: body.toString("utf8") });
        } catch (error) { reject(error); }
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
  if (response.redirect && response.status >= 300 && response.status < 400 && redirects < 2) {
    return publicGet(new URL(response.redirect, url).toString(), signal, redirects + 1);
  }
  return { status: response.status, body: response.body, url: url.toString() };
}

async function readAmazonPage(url: URL, signal: AbortSignal) {
  // This exact public host publishes the detail HTML directly. Keep redirects off for this request.
  const response = await fetch(url, { redirect: "manual", signal });
  if (response.status !== 200 || !response.body) return { status: response.status, body: "", url: url.toString() };
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) return null;
      chunks.push(Buffer.from(value));
    }
    return { status: response.status, body: Buffer.concat(chunks).toString("utf8"), url: url.toString() };
  } finally { await reader.cancel().catch(() => {}); }
}

const rec = (value: unknown) => value && typeof value === "object" ? value as Record<string, unknown> : {};
const relevantTitle = (expected: string, title: unknown) => typeof title === "string" && titleScore(expected, title) >= 0.5;
const detailsHeading = /\b(?:responsibilities|qualifications|requirements|what you(?:’|'| wi)ll do|what you(?:’|'| wi)ll bring|about (?:the|this) role|in this role)\b/gi;
export type PublicPosting = { status: "open"; description: string; url: string; posted?: string; deadline?: string; title?: string; location?: string; workplace?: string; pay?: string } | { status: "closed" };

export function extractPublicPosting(html: string, title: string, url: string, exactRequisition = false): PublicPosting | null {
  const source = new URL(url);
  if (source.hostname.endsWith(".my.salesforce-sites.com") && /\/fRecruit__ApplyJob$/i.test(source.pathname)) {
    const fields = new Map<string, string>();
    for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
      if (cells.length !== 2) continue;
      const label = postingText(cells[0]?.[1])?.toLowerCase();
      const content = postingText(cells[1]?.[1]);
      if (label && content) fields.set(label, content);
    }
    const name = fields.get("job title");
    const description = [fields.get("job description"), fields.get("key responsibilities")].filter(Boolean).join("\n\n");
    if (name && relevantTitle(title, name) && description.length >= 300) {
      const hourly = description.match(/(?:\bcompensation:\s*[^.?!]*?|\bpays?\s+)\$(\d[\d,]*(?:\.\d{2})?)\s*(?:per hour|\/hr)/i)?.[1];
      return { status: "open", url, title: name, description, location: fields.get("office location"),
        workplace: fields.get("work place type"), pay: hourly ? `$${hourly}/hr` : undefined };
    }
  }
  for (const script of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value: unknown = JSON.parse(script[1]!);
      const entries = Array.isArray(value) ? value : Array.isArray(rec(value)["@graph"]) ? rec(value)["@graph"] as unknown[] : [value];
      for (const entry of entries.map(rec)) {
        if (![entry["@type"]].flat().some((type) => typeof type === "string" && /(?:^|\/)JobPosting$/.test(type))) continue;
        const description = postingText(entry.description);
        if (!description || description.length < 120 || typeof entry.title !== "string" || (!exactRequisition && !relevantTitle(title, entry.title))) continue;
        return { status: "open", url, description, title: entry.title, posted: typeof entry.datePosted === "string" ? entry.datePosted : undefined,
          deadline: typeof entry.validThrough === "string" ? entry.validThrough : undefined };
      }
    } catch { /* A malformed script does not invalidate neighboring posting data. */ }
  }
  const heading = postingText(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1])
    ?? postingText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  if (!heading || (!exactRequisition && !relevantTitle(title, heading))) return null;
  const main = html.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? html;
  const content = postingText(main.replace(/<(header|footer|nav|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ""));
  if (!content || content.length < 300 || (content.match(detailsHeading)?.length ?? 0) < 2) return null;
  return { status: "open", url, description: content };
}

function publicRequisition(url: URL) {
  const host = url.hostname.replace(/^www\./, "");
  if (host === "amazon.jobs") return url.pathname.match(/\/jobs\/(\d+)(?:\/|$)/)?.[1];
  if (host === "careers.withwaymo.com") return url.searchParams.get("gh_jid")?.match(/^\d+$/)?.[0];
  if (host === "lifeattiktok.com") return url.pathname.match(/^\/search\/(\d+)\/?$/)?.[1];
}

async function readOraclePosting(url: URL, signal: AbortSignal): Promise<PublicPosting | null> {
  const id = url.hostname.endsWith(".fa.ocs.oraclecloud.com") && url.pathname.match(/\/job\/(\d+)\/?$/i)?.[1];
  if (!id) return null;
  const endpoint = new URL("/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails", url);
  endpoint.search = new URLSearchParams({ finder: `ById;Id=${id}`, expand: "all", onlyData: "true" }).toString();
  const response = await publicGet(endpoint.toString(), signal);
  if (!response || response.status !== 200) return null;
  const items = rec(JSON.parse(response.body)).items;
  const job = Array.isArray(items) ? items.map(rec).find((item) => String(item.Id) === id) : null;
  if (!job || typeof job.Title !== "string") return null;
  const description = [...new Set([job.ExternalDescriptionStr, job.ExternalResponsibilitiesStr, job.ExternalQualificationsStr].map(postingText).filter(Boolean))].join("\n\n");
  return description.length >= 120 ? { status: "open", url: url.toString(), description,
    posted: typeof job.ExternalPostedStartDate === "string" ? job.ExternalPostedStartDate : undefined,
    deadline: typeof job.ExternalPostedEndDate === "string" ? job.ExternalPostedEndDate : undefined } : null;
}

export async function readPublicPosting(url: string, title: string, signal: AbortSignal): Promise<PublicPosting | null> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  try {
    const original = new URL(url);
    if (original.hostname === "amazon.jobs") original.hostname = "www.amazon.jobs";
    const oracle = await readOraclePosting(original, deadline);
    if (oracle) return oracle;
    const amazon = original.origin === "https://www.amazon.jobs" && !original.username && !original.password && publicRequisition(original);
    const response = amazon ? await readAmazonPage(original, deadline) : await publicGet(original.toString(), deadline);
    if (!response) return null;
    // A missing original posting proves closure. A broken redirect does not.
    if ((response.status === 404 || response.status === 410) && response.url === original.toString()) return { status: "closed" };
    if (response.status !== 200) return null;
    const resolved = new URL(response.url);
    const requisition = publicRequisition(original);
    const exact = !!requisition && original.hostname.replace(/^www\./, "") === resolved.hostname.replace(/^www\./, "") && requisition === publicRequisition(resolved);
    return extractPublicPosting(response.body, title, response.url, exact);
  } catch { return null; }
}
