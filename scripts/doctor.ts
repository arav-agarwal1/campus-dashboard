// bun run doctor — checks every piece of setup and says what to do next.
// When the dashboard service is running, its own checks are used: it has the Full Disk Access
// that Apple Mail needs, which a terminal-launched process may not.
import { config } from "../server/config";
import { runChecks, type Check } from "../server/doctor";

const color = { ok: "\x1b[32m✓\x1b[0m", warn: "\x1b[33m!\x1b[0m", fail: "\x1b[31m✕\x1b[0m", todo: "\x1b[90m○\x1b[0m" };
const local = await runChecks({ includeService: true });
let checks: Check[] = local;
try {
  const r = await fetch(`http://127.0.0.1:${config.port}/api/setup`, { signal: AbortSignal.timeout(20_000) });
  if (r.ok) {
    const remote = (await r.json()) as Check[];
    checks = [...remote, ...local.filter((c) => c.id === "service" || c.id === "server")];
  }
} catch {}
console.log("\nCollege Dashboard setup check\n");
for (const c of checks) {
  console.log(`${color[c.status]} ${c.label}\n    ${c.detail}`);
  if (c.fix && c.status !== "ok") console.log(`    \x1b[36m→ ${c.fix}\x1b[0m`);
}
const ok = checks.filter((c) => c.status === "ok").length;
console.log(`\n${ok}/${checks.length} passing\n`);
process.exit(checks.some((c) => c.status === "fail") ? 1 : 0);
