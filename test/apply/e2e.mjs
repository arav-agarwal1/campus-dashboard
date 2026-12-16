// End-to-end check of the apply runner against the local mock forms.
//   bun test/apply/mock-server.ts &      (port 4400)
//   bun run test:apply                   (runs this file in Electron; SHOW=1 to watch)
import { app, BrowserWindow } from "electron";
import { readFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { runApplication } from "../../desktop/apply/runner.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.MOCK_URL ?? "http://localhost:4400";
const profile = JSON.parse(readFileSync(join(here, "..", "..", "applicant.example.json"), "utf8"));
const pdf = join(here, "sample.pdf");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);

const CASES = [
  { name: "greenhouse-classic", ats: "greenhouse", expect: "submitted" },
  { name: "greenhouse-new", ats: "greenhouse", expect: "submitted" },
  { name: "lever", ats: "lever", expect: "submitted" },
  { name: "ashby", ats: "ashby", expect: "submitted" },
  { name: "generic", ats: "generic", expect: "submitted" },
  { name: "captcha", ats: "greenhouse", expect: "needs_you" },
  { name: "workday", ats: "workday", expect: "submitted" },
  { name: "greenhouse-classic", ats: "greenhouse", expect: "needs_you", mode: "review", label: "review mode" },
].filter((c) => !only || c.name === only);

app.on("window-all-closed", () => {}); // keep running between cases

app.whenReady().then(async () => {
  const results = [];
  for (const c of CASES) {
    await fetch(`${BASE}/reset/${c.name}`, { method: "POST" }).catch(() => {});
    const win = new BrowserWindow({ show: !!process.env.SHOW, width: 1200, height: 900, webPreferences: { partition: `test-${c.name}-${Date.now()}` } });
    const lines = [];
    const ctx = {
      wc: win.webContents,
      payload: {
        item: { id: 1, url: `${BASE}/${c.name}`, ats: c.ats, company: "Acme Robotics", title: "Software Intern" },
        applicant: profile,
        files: { resume: pdf, cover_letter: pdf },
        coverLetterText: "Dear Hiring Team,\n\nI am excited to apply.\n\nBest,\nAlex",
        keychainService: "unused-in-tests",
      },
      mode: c.mode ?? "auto",
      autoWithDrafted: true,
      userData: mkdtempSync(join(tmpdir(), "apply-e2e-")),
      getPassword: async () => "Test-Only-Passw0rd!",
      log: (l) => lines.push(l),
      api: async (path, body) => {
        if (path.includes("/answers")) return { answers: Object.fromEntries((body?.questions ?? []).map((q) => [q.label, `Sample answer for: ${q.label}`])) };
        if (path.includes("verify-link")) return { link: `${BASE}/workday?verified=1` };
        return {};
      },
    };
    const t0 = Date.now();
    const res = await runApplication(ctx);
    const out = await fetch(`${BASE}/out/${c.name}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const pass = res.status === c.expect && (c.expect !== "submitted" || !!out);
    results.push({ case: c.label ? `${c.name} (${c.label})` : c.name, pass, status: res.status, note: res.note, secs: Math.round((Date.now() - t0) / 1000) });
    console.log(`\n=== ${c.name}${c.label ? ` (${c.label})` : ""}: ${pass ? "PASS" : "FAIL"} → ${res.status}${res.note ? ` · ${res.note}` : ""}`);
    for (const l of lines) console.log("   ", l);
    if (out) console.log("    server received:", JSON.stringify(out).slice(0, 600));
    win.destroy();
  }
  console.log("\nSUMMARY");
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.case.padEnd(32)} ${r.status}${r.pass ? "" : ` · ${r.note ?? ""}`}`);
  app.exit(results.every((r) => r.pass) ? 0 : 1);
});
