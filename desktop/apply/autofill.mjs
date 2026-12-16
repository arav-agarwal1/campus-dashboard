// The Autofill button: fill whatever page the active tab shows from the applicant profile and approved answers.
// One press fills the current page only. It never clicks Next or Submit, never touches captchas, never types a
// password, and leaves terms/attestation checkboxes for the applicant.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setFile } from "./runner.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FILLER = readFileSync(join(here, "filler.js"), "utf8");
const WORKDAY = readFileSync(join(here, "workday.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WORKDAY_HOST = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/i;

/**
 * ctx: { applicant, answers, files: { resume, cover_letter }, coverLetterText }
 * Resolves to { filled: string[], left: { label, required }[], uploaded: string[], passwords, captcha, confirmation }.
 */
export async function autofillPage(wc, ctx) {
  const url = wc.getURL();
  if (!/^https?:/i.test(url)) return { error: "Open an application or sign-up page first." };
  if (wc.isLoading()) for (let i = 0; i < 50 && wc.isLoading(); i++) await sleep(200);
  const host = new URL(url).hostname;
  const out = { filled: [], left: [], uploaded: [], passwords: 0, captcha: false, confirmation: false };
  const missing = (m) => ({ label: m.label, required: !!m.required, type: m.type, maxLength: m.maxLength, options: m.options });
  const fileFor = (kind) => (kind === "resume" ? ctx.files?.resume : kind === "cover_letter" ? ctx.files?.cover_letter : null);
  const upload = async (files) => {
    for (const f of files) {
      const path = fileFor(f.kind);
      if (path && existsSync(path) && await setFile(wc, f.dashId, path).catch(() => false)) out.uploaded.push(f.kind === "resume" ? "Resume" : "Cover letter");
      else if (f.kind !== "other" || f.required) out.left.push({ label: `${f.label} (upload)`, required: !!f.required });
    }
  };

  if (WORKDAY_HOST.test(host)) {
    await wc.executeJavaScript(WORKDAY);
    const step = await wc.executeJavaScript(`window.__dashWorkday(${JSON.stringify({ profile: ctx.applicant, answers: ctx.answers, mode: "signin", leaveConsent: true })})`);
    out.filled = (step.did ?? []).filter((d) => !/^(job page|start modal|sign-in page: going|verification email)|error/i.test(d));
    out.left = [...(step.missing ?? []).map(missing), ...(step.left ?? []).map((label) => ({ label, required: true }))];
    out.passwords = step.passwordFields?.length ?? 0;
    out.captcha = !!step.captcha;
    out.confirmation = step.page === "submitted";
    await upload(step.files ?? []);
    return out;
  }

  const input = JSON.stringify({
    ats: /(^|\.)linkedin\.com$/i.test(host) ? "linkedin" : "generic",
    profile: ctx.applicant, answers: ctx.answers ?? {}, coverLetterText: ctx.coverLetterText ?? undefined, leaveConsent: true,
  });
  const fill = async (frame) => {
    await frame.executeJavaScript(FILLER);
    return frame.executeJavaScript(`window.__dashFill(${input})`);
  };
  // The main page also covers same-origin iframes; employer pages often embed the ATS form cross-origin.
  const main = wc.mainFrame;
  const frames = [main, ...main.framesInSubtree.filter((f) => f !== main && /^https?:/.test(f.url) && f.origin !== main.origin)];
  for (const frame of frames) {
    let report = await fill(frame).catch(() => null);
    if (!report) continue;
    const filled = new Set(report.filled.map((f) => f.label));
    if (frame === main && report.files.length) {
      const before = out.uploaded.length;
      await upload(report.files);
      if (out.uploaded.length > before) {
        await sleep(2000); // resume parsers add or prefill fields
        const again = await fill(frame).catch(() => null);
        if (again) { again.filled.forEach((f) => filled.add(f.label)); report = { ...report, missing: again.missing }; }
      }
    } else {
      for (const f of report.files) if (f.kind !== "other" || f.required) out.left.push({ label: `${f.label} (upload: drag it from Documents)`, required: !!f.required });
    }
    out.filled.push(...[...filled].map((label) => label || "(unlabeled field)"));
    out.left.push(...report.missing.map(missing));
    out.passwords += report.passwords ?? 0;
    out.captcha ||= !!report.captcha;
    out.confirmation ||= !!report.confirmation;
  }
  return out;
}
