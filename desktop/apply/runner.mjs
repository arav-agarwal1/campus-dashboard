// Drives one application in a visible workspace tab: fill → upload files → (answers) → submit or hand off.
// Page logic lives in filler.js / workday.js (injected); this file does what pages can't:
// file uploads (CDP), typing a test-only password in the mock-form tests (never a stored one), clicking, waiting.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FILLER = readFileSync(join(here, "filler.js"), "utf8");
const WORKDAY = readFileSync(join(here, "workday.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


async function waitForLoad(wc, settleMs = 1200, timeoutMs = 30000) {
  const t0 = Date.now();
  while (wc.isLoading() && Date.now() - t0 < timeoutMs) await sleep(200);
  await sleep(settleMs);
}

async function waitForDomChange(wc, beforeSig, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(500);
    if (wc.isLoading()) continue;
    const sig = await pageSig(wc);
    if (sig !== beforeSig) { await sleep(800); return true; }
  }
  return false;
}

const pageSig = (wc) => wc.executeJavaScript(`location.href + "|" + document.body.innerText.length + "|" + document.querySelectorAll("input,select,textarea,button").length`).catch(() => "");

/** Click like a person would (pointer + mouse + click), which React and Workday's overlays need. */
async function click(wc, dashId) {
  return wc.executeJavaScript(`(() => {
    const el = document.querySelector('[data-dash-id="${dashId}"]');
    if (!el) return false;
    el.scrollIntoView({ block: "center" });
    const o = { bubbles: true, cancelable: true, view: window };
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, o));
    el.click();
    return true;
  })()`).catch(() => false);
}

async function withDebugger(wc, fn) {
  const dbg = wc.debugger;
  const attached = dbg.isAttached();
  if (!attached) dbg.attach("1.3");
  try { return await fn(dbg); } finally { if (!attached) try { dbg.detach(); } catch {} }
}

/** Set a file input by its data-dash-id through the DevTools protocol (pages can't do this themselves). */
export async function setFile(wc, dashId, path) {
  return withDebugger(wc, async (dbg) => {
    const { root } = await dbg.sendCommand("DOM.getDocument", { depth: -1, pierce: true });
    const { nodeId } = await dbg.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-dash-id="${dashId}"]` });
    if (!nodeId) return false;
    await dbg.sendCommand("DOM.setFileInputFiles", { nodeId, files: [path] });
    return true;
  });
}

/** Type the password into a field without it ever entering page JavaScript. */
async function typeSecret(wc, dashId, secret) {
  const ok = await wc.executeJavaScript(`(() => { const el = document.querySelector('[data-dash-id="${dashId}"]'); if (!el) return false; el.focus(); el.select?.(); return true; })()`);
  if (!ok) return false;
  await wc.insertText(secret);
  await wc.executeJavaScript(`document.querySelector('[data-dash-id="${dashId}"]')?.dispatchEvent(new Event("blur", { bubbles: true }))`).catch(() => {});
  return true;
}

/** Standard ATS URLs: go straight to the application form. */
function formUrl(url, ats) {
  try {
    const u = new URL(url);
    if (ats === "lever" && /(^|\.)lever\.co$/.test(u.hostname) && !/\/apply\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/$/, "") + "/apply";
    if (ats === "ashby" && /(^|\.)ashbyhq\.com$/.test(u.hostname) && !/\/application\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/$/, "") + "/application";
    return u.toString();
  } catch { return url; }
}

/**
 * Run one application. ctx: { wc, payload, mode: "auto"|"review", api(path, body?), log(line), status(s, note?), userData }
 * Resolves to { status, note }.
 */
export async function runApplication(ctx) {
  const { payload } = ctx;
  const ats = payload.item.ats;
  try {
    if (ats === "workday") return await runWorkday(ctx);
    return await runForm(ctx, ats === "linkedin" ? "linkedin" : ats);
  } catch (e) {
    ctx.log(`error: ${e.message}`);
    return { status: "needs_you", note: `Stopped: ${e.message}` };
  }
}

// ---------- Greenhouse / Lever / Ashby / generic ----------
async function runForm(ctx, ats) {
  const { wc, payload } = ctx;
  if (!ctx.resume) {
    await wc.loadURL(formUrl(payload.item.url, ats)).catch(() => {});
    await waitForLoad(wc, 2000);
  }

  // Company pages often embed the ATS form in an iframe; open the form itself.
  const embed = await wc.executeJavaScript(`(() => { const f = [...document.querySelectorAll("iframe")].find((f) => /greenhouse\\.io|lever\\.co|ashbyhq\\.com/.test(f.src)); return f ? f.src : null; })()`).catch(() => null);
  if (embed) { ctx.log(`opening embedded form ${new URL(embed).hostname}`); await wc.loadURL(embed); await waitForLoad(wc, 2000); }

  const fill = async (answers = {}) => {
    await wc.executeJavaScript(FILLER);
    return wc.executeJavaScript(`window.__dashFill(${JSON.stringify({ ats, profile: payload.applicant, answers, coverLetterText: payload.coverLetterText ?? undefined })})`);
  };

  let report = await fill();
  ctx.log(`filled ${report.filled.length} field(s); ${report.missing.length} unanswered; ${report.files.length} upload slot(s)`);
  if (report.confirmation) return { status: "submitted", note: "Already submitted (confirmation page)." };

  // Files
  let uploaded = 0;
  for (const f of report.files) {
    const path = f.kind === "resume" ? payload.files.resume : f.kind === "cover_letter" ? payload.files.cover_letter : null;
    if (path && existsSync(path) && await setFile(wc, f.dashId, path)) { uploaded++; ctx.log(`uploaded ${f.kind}`); }
  }
  if (uploaded) { await sleep(2500); report = await fill(); } // résumé parsers add or prefill fields

  // Free-text questions: draft with the small model, from this application's CV and letter.
  let drafted = false;
  const textMissing = report.missing.filter((m) => m.type === "text" || m.type === "textarea");
  if (textMissing.length) {
    ctx.log(`drafting ${textMissing.length} answer(s)`);
    const { answers } = await ctx.api(`/api/apply/${payload.item.id}/answers`, { questions: textMissing });
    if (answers && Object.keys(answers).length) { drafted = true; report = await fill(answers); }
  }

  const missingFiles = report.files.filter((f) => f.required && !(f.kind === "resume" ? payload.files.resume : f.kind === "cover_letter" ? payload.files.cover_letter : null));
  const blockers = [...report.missing.filter((m) => m.required).map((m) => m.label), ...missingFiles.map((f) => `${f.label} (file)`)];

  if (report.captcha) return handOff(ctx, "A captcha needs you. Solve it, check the form, and click Submit.");
  if (blockers.length) return handOff(ctx, `Needs your answer: ${blockers.slice(0, 5).join("; ")}${blockers.length > 5 ? "…" : ""}`);
  if (!report.submit) return handOff(ctx, "Filled what I could, but couldn't find the Submit button. Finish in the tab.");
  if (ctx.mode === "review") return handOff(ctx, "Filled and ready. Review the tab and click Submit.");
  if (drafted && !ctx.autoWithDrafted) return handOff(ctx, "Drafted answers to custom questions. Review them, then click Submit.");

  ctx.log("submitting");
  await click(wc, report.submit);
  return await confirmAfterSubmit(ctx);
}

async function confirmAfterSubmit(ctx, timeoutMs = 45000) {
  const { wc } = ctx;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(1500);
    if (wc.isDestroyed()) return { status: "ready", note: "Application tab closed." };
    if (wc.isLoading()) continue;
    await wc.executeJavaScript(FILLER).catch(() => {});
    const s = await wc.executeJavaScript("window.__dashState()").catch(() => null);
    if (!s) continue;
    if (s.confirmation) return { status: "submitted", note: "Submitted. The site confirmed it." };
    if (s.captcha) return handOff(ctx, "The site showed a captcha after Submit. Solve it in the tab.");
    if (s.errors?.length && Date.now() - t0 > 4000) return handOff(ctx, `The site reported: ${s.errors.slice(0, 3).join("; ")}`);
  }
  return handOff(ctx, "Clicked Submit but saw no confirmation. Check the tab.");
}

/** Leave the tab open for the user and keep watching for the confirmation page. */
function handOff(ctx, note) {
  ctx.log(`handed off: ${note}`);
  ctx.watch?.();
  return { status: "needs_you", note };
}

/** After a hand-off, watch the tab for up to 30 minutes and mark submitted when the confirmation appears. */
export function watchForConfirmation(wc, onConfirmed, minutes = 30) {
  let stopped = false;
  (async () => {
    const t0 = Date.now();
    while (!stopped && !wc.isDestroyed() && Date.now() - t0 < minutes * 60000) {
      await sleep(4000);
      // The tab can be closed while we sleep; touching a destroyed WebContents throws.
      if (stopped || wc.isDestroyed()) return;
      if (wc.isLoading()) continue;
      const ok = await wc.executeJavaScript(`/thank you for (applying|your application)|application (has been )?(submitted|received)|we('|’)ve received your application|thanks for applying|your application was received/i.test(document.body.innerText)`).catch(() => false);
      if (ok) { stopped = true; onConfirmed(); }
    }
  })().catch(() => { stopped = true; });
  return () => { stopped = true; };
}

// ---------- Workday ----------
function accountsFile(userData) { return join(userData, "workday-accounts.json"); }
function knownTenants(userData) { try { return JSON.parse(readFileSync(accountsFile(userData), "utf8")); } catch { return []; } }
function rememberTenant(userData, host) {
  const list = knownTenants(userData);
  if (!list.includes(host)) writeFileSync(accountsFile(userData), JSON.stringify([...list, host], null, 2));
}

async function runWorkday(ctx) {
  const { wc, payload } = ctx;
  const host = new URL(payload.item.url).hostname;
  let mode = knownTenants(ctx.userData).includes(host) ? "signin" : "create";
  let answers = {};
  let draftedAnswers = false;
  const attemptedQuestions = new Set();
  let lastKey = "";
  let repeats = 0;
  const createdAt = new Date().toISOString();

  if (!ctx.resume) {
    await wc.loadURL(payload.item.url).catch(() => {});
    await waitForLoad(wc, 2500);
  }

  for (let i = 0; i < 30; i++) {
    await wc.executeJavaScript(WORKDAY);
    const step = await wc.executeJavaScript(`window.__dashWorkday(${JSON.stringify({ profile: payload.applicant, answers, mode })})`);
    ctx.log(`workday: ${step.page}${step.did?.length ? ` (${step.did.slice(0, 4).join(", ")})` : ""}`);
    if (step.error) ctx.log(`workday note: ${step.error}`);

    if (step.page === "submitted") return { status: "submitted", note: "Workday confirmed the application." };
    if (step.captcha) return handOff(ctx, "Workday showed a captcha. Solve it in the tab and continue.");

    if (step.needsEmailVerification) {
      ctx.log("waiting for the verification email");
      let link = null;
      for (let k = 0; k < 30 && !link; k++) {
        await sleep(10000);
        if (wc.isDestroyed()) return { status: "ready", note: "Application tab closed." };
        link = (await ctx.api(`/api/apply/verify-link?since=${encodeURIComponent(createdAt)}&host=${encodeURIComponent(host)}`)).link;
      }
      if (!link) return handOff(ctx, "Workday sent a verification email I couldn't find. Open it from your inbox, then click Fill again.");
      await wc.loadURL(link).catch(() => {});
      await waitForLoad(wc, 3000);
      rememberTenant(ctx.userData, host);
      mode = "signin";
      await wc.loadURL(payload.item.url).catch(() => {});
      await waitForLoad(wc, 2500);
      continue;
    }

    if (step.passwordFields?.length) {
      // The app never types a stored password: a shared password typed into whatever page asks for it could go to a look-alike site.
      // Only the mock-form tests pass getPassword.
      if (!ctx.getPassword) return handOff(ctx, "This page needs a password. Sign in or create the account yourself, then click Fill again.");
      const secret = await ctx.getPassword();
      for (const id of step.passwordFields) await typeSecret(wc, id, secret);
      ctx.log(`entered portal password (${step.passwordFields.length} field${step.passwordFields.length > 1 ? "s" : ""})`);
      if (step.page === "create_account") rememberTenant(ctx.userData, host);
    }

    for (const f of step.files ?? []) {
      const path = f.kind === "resume" ? payload.files.resume : f.kind === "cover_letter" ? payload.files.cover_letter : null;
      if (path && existsSync(path) && await setFile(wc, f.dashId, path)) { ctx.log(`uploaded ${f.kind}`); await sleep(3000); }
    }

    const required = (step.missing ?? []).filter((m) => m.required);
    const textMissing = (step.missing ?? []).filter((m) =>
      (m.type === "text" || m.type === "textarea") && !attemptedQuestions.has(m.label));
    if (textMissing.length) {
      textMissing.forEach((m) => attemptedQuestions.add(m.label));
      ctx.log(`drafting ${textMissing.length} answer(s)`);
      const r = await ctx.api(`/api/apply/${payload.item.id}/answers`, { questions: textMissing });
      if (r.answers && Object.keys(r.answers).length) { answers = { ...answers, ...r.answers }; draftedAnswers = true; continue; }
    }
    if (required.length) return handOff(ctx, `Workday needs your answer: ${required.slice(0, 5).map((m) => m.label).join("; ")}`);
    if (!step.next) return handOff(ctx, `Workday page "${step.page}" needs you. Continue in the tab.`);

    if (step.nextIsSubmit) {
      if (ctx.mode === "review" || (draftedAnswers && !ctx.autoWithDrafted)) return handOff(ctx, "Workday application is on the Review page. Check it and click Submit.");
      ctx.log("submitting");
    }

    const key = `${step.page}|${await pageSig(wc)}`;
    repeats = key === lastKey ? repeats + 1 : 0;
    lastKey = key;
    if (repeats >= 2) return handOff(ctx, `Stuck on Workday page "${step.page}" (a field may be invalid). Continue in the tab.`);

    const before = await pageSig(wc);
    await click(wc, step.next);
    await waitForDomChange(wc, before);
    if (step.page === "signin" && mode === "create") mode = "signin";
  }
  return handOff(ctx, "Workday flow ran long. Continue in the tab.");
}
