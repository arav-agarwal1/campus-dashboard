import { config } from "./config";
import { AI_PATH, type AiProvider } from "./ai";

export type UsageWindow = {
  usedPercent: number;
  remainingPercent: number;
  durationMins: number | null;
  resetsAt: number | null;
  resetLabel: string | null;
};

export type ProviderLimits = {
  provider: AiProvider;
  status: "ok" | "unavailable";
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
  checkedAt: string;
  error?: string;
};

const window = (usedPercent: number, durationMins: number | null, resetsAt: number | null, resetLabel: string | null): UsageWindow => ({
  usedPercent,
  remainingPercent: Math.max(0, 100 - usedPercent),
  durationMins,
  resetsAt,
  resetLabel,
});

const stripTerminal = (text: string) => text
  .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");

export function parseClaudeLimits(raw: string): Pick<ProviderLimits, "fiveHour" | "weekly"> {
  const text = stripTerminal(raw);
  const five = [...text.matchAll(/Current session\s+(\d{1,3})% used\s+Resets ([^\r\n]+)/g)].at(-1);
  const week = [...text.matchAll(/Current week \(all models\)\s+(\d{1,3})% used\s+Resets ([^\r\n]+)/g)].at(-1);
  return {
    fiveHour: five ? window(Number(five[1]), 300, null, five[2].trim()) : null,
    weekly: week ? window(Number(week[1]), 10_080, null, week[2].trim()) : null,
  };
}

export function parseCodexLimits(raw: string): Pick<ProviderLimits, "fiveHour" | "weekly"> {
  let snapshot: any = null;
  for (const line of raw.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const message = JSON.parse(line);
      if (message.id === 2) snapshot = message.result?.rateLimitsByLimitId?.codex ?? message.result?.rateLimits;
    } catch {}
  }
  const values = [snapshot?.primary, snapshot?.secondary].filter(Boolean);
  const convert = (value: any) => value ? window(Number(value.usedPercent ?? 0), value.windowDurationMins == null ? null : Number(value.windowDurationMins), value.resetsAt == null ? null : Number(value.resetsAt), null) : null;
  return {
    fiveHour: convert(values.find((value: any) => Number(value.windowDurationMins) === 300)),
    weekly: convert(values.find((value: any) => Number(value.windowDurationMins) === 10_080)),
  };
}

async function claudeLimits(): Promise<ProviderLimits> {
  const script = `set timeout 25
log_user 1
spawn $env(CLAUDE_USAGE_BIN) --ax-screen-reader
expect -re {\\$}
send -- "/usage\\r"
expect -re {Current week \\(all models\\)}
sleep 5
send -- "\\033"
sleep 1
send -- "/exit\\r"
expect eof`;
  const proc = Bun.spawn(["/usr/bin/expect", "-c", script], {
    cwd: config.jobSearchDir,
    env: { ...process.env, PATH: AI_PATH, CLAUDE_USAGE_BIN: config.claudeBin },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill(), 30_000);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  const parsed = parseClaudeLimits(`${out}\n${err}`);
  if (!parsed.fiveHour && !parsed.weekly) throw new Error(code === 0 ? "Claude did not return usage windows" : "Claude usage screen unavailable");
  return { provider: "claude", status: "ok", ...parsed, checkedAt: new Date().toISOString() };
}

async function codexLimits(): Promise<ProviderLimits> {
  const proc = Bun.spawn([config.codexBin, "app-server", "--stdio"], {
    cwd: config.jobSearchDir,
    env: { ...process.env, PATH: AI_PATH },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  proc.stdin.write(`${JSON.stringify({ id: 1, method: "initialize", params: { clientInfo: { name: "college-dashboard", version: "1.0.0" }, capabilities: { experimentalApi: true } } })}\n`);
  await Bun.sleep(750);
  proc.stdin.write(`${JSON.stringify({ method: "initialized" })}\n${JSON.stringify({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } })}\n`);
  await Bun.sleep(5_000);
  proc.stdin.end();
  const timer = setTimeout(() => proc.kill(), 10_000);
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  clearTimeout(timer);
  const parsed = parseCodexLimits(out);
  if (!parsed.fiveHour && !parsed.weekly) throw new Error("ChatGPT did not return usage windows");
  return { provider: "openai", status: "ok", ...parsed, checkedAt: new Date().toISOString() };
}

let cached: { expires: number; value: ProviderLimits[] } | null = null;

export async function accountUsageLimits(force = false): Promise<ProviderLimits[]> {
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  const checkedAt = new Date().toISOString();
  const read = async (provider: AiProvider, fn: () => Promise<ProviderLimits>): Promise<ProviderLimits> => {
    try { return await fn(); }
    catch (e) { return { provider, status: "unavailable", fiveHour: null, weekly: null, checkedAt, error: (e as Error).message }; }
  };
  const value = await Promise.all([read("claude", claudeLimits), read("openai", codexLimits)]);
  cached = { expires: Date.now() + 2 * 60_000, value };
  return value;
}
