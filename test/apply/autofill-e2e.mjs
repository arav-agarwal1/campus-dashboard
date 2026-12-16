// End-to-end check of the Autofill button against the local mock forms.
//   bun test/apply/mock-server.ts &      (port 4400)
//   electron test/apply/autofill-e2e.mjs [--only=name]   (SHOW=1 to watch)
// Autofill must fill what it can, never submit, never fill passwords, and leave agreements unticked.
import { app, BrowserWindow } from "electron";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { autofillPage } from "../../desktop/apply/autofill.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.MOCK_URL ?? "http://localhost:4400";
const applicant = JSON.parse(readFileSync(join(here, "..", "..", "applicant.example.json"), "utf8"));
const pdf = join(here, "sample.pdf");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);

const pageValues = (wc) => wc.executeJavaScript(`(() => {
  const v = {};
  for (const el of document.querySelectorAll("input,textarea,select")) {
    const key = el.name || el.id; if (!key) continue;
    v[key] = el.type === "checkbox" || el.type === "radio" ? (v[key] === true || el.checked) : el.type === "file" ? el.files.length : el.value;
  }
  return { values: v, url: location.href };
})()`);

const CASES = [
  {
    name: "signup",
    check: (r, page) => [
      ["first name", page.values.firstName === applicant.firstName],
      ["last name", page.values.lastName === applicant.lastName],
      ["email", page.values.email === applicant.email],
      ["confirm email", page.values.emailConfirm === applicant.email],
      ["password empty", page.values.password === "" && page.values.passwordConfirm === ""],
      ["security answer empty", page.values.securityAnswer === ""],
      ["terms left unticked", page.values.terms === false],
      ["marketing left unticked", page.values.news === false],
      ["reports 2 password fields", r.passwords === 2],
      ["terms listed as left", r.left.some((l) => /terms/i.test(l.label))],
    ],
  },
  { name: "greenhouse-classic", check: (r) => [["filled several fields", r.filled.length >= 5], ["uploaded resume", r.uploaded.includes("Resume")]] },
  { name: "greenhouse-new", check: (r) => [["filled several fields", r.filled.length >= 5]] },
  { name: "lever", check: (r) => [["filled several fields", r.filled.length >= 5]] },
  { name: "ashby", check: (r) => [["filled several fields", r.filled.length >= 5]] },
  { name: "generic", check: (r) => [["filled several fields", r.filled.length >= 4]] },
  { name: "captcha", check: (r) => [["saw the captcha", r.captcha === true]] },
].filter((c) => !only || c.name === only);

app.on("window-all-closed", () => {});

app.whenReady().then(async () => {
  let failed = 0;
  for (const c of CASES) {
    await fetch(`${BASE}/reset/${c.name}`, { method: "POST" }).catch(() => {});
    const win = new BrowserWindow({ show: !!process.env.SHOW, width: 1200, height: 900, webPreferences: { partition: `autofill-${c.name}-${Date.now()}` } });
    await win.loadURL(`${BASE}/${c.name}`);
    const report = await autofillPage(win.webContents, { applicant, answers: {}, files: { resume: pdf, cover_letter: pdf }, coverLetterText: "Dear Hiring Team,\n\nHello.\n\nBest,\nAlex" });
    await new Promise((r) => setTimeout(r, 1500)); // give a (wrongly) triggered submit time to arrive
    const page = await pageValues(win.webContents);
    const submitted = await fetch(`${BASE}/out/${c.name}`).then((r) => r.ok).catch(() => false);
    const checks = [["no error", !report.error], ["did not submit", !submitted && page.url === `${BASE}/${c.name}`], ...c.check(report, page)];
    const bad = checks.filter(([, ok]) => !ok);
    if (bad.length) failed++;
    console.log(`\n=== ${c.name}: ${bad.length ? "FAIL" : "PASS"}  filled ${report.filled?.length ?? 0}, uploaded ${report.uploaded?.join("+") || "none"}, left ${report.left?.length ?? 0}, passwords ${report.passwords ?? 0}`);
    for (const [label, ok] of checks) console.log(`    ${ok ? "ok  " : "FAIL"} ${label}`);
    if (bad.length) console.log("    left:", JSON.stringify(report.left), report.error ?? "");
    win.destroy();
  }
  console.log(`\n${failed ? `${failed} case(s) failed` : "All autofill cases passed"}`);
  app.exit(failed ? 1 : 0);
});
