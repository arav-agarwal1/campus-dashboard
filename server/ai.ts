import { existsSync } from "node:fs";
import { join } from "node:path";
import { config, ROOT } from "./config";
import { db } from "./db";

export type AiProvider = "claude" | "openai";
export type AiTask = "draft" | "answer" | "search" | "rank";
type ModelMap = Record<AiTask, string>;

const HOME = process.env.HOME ?? "";
export const AI_PATH = [
  "/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin",
  join(HOME, ".local", "bin"), join(HOME, ".bun", "bin"),
].join(":");

/**
 * Paths no AI run may read, even with a broad Read rule: sign-in tokens, keys and the dashboard's own data.
 * Agent runs also read untrusted web pages, so a page that talks the model into reading one of these could leak it.
 */
export const SENSITIVE_READ_DENY = [
  "~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/**", "~/.netrc", "~/.npmrc", "~/.zsh_history", "~/.bash_history",
  "~/Library/**", "~/.claude.json", "~/.claude/**", "~/.codex/**",
  `/${ROOT}/secrets/**`, `/${ROOT}/data/**`, `/${ROOT}/.env`, `/${ROOT}/.env.*`,
].flatMap((path) => [`Read(${path})`, `Edit(${path})`, `Write(${path})`]);

/** File tools limited to the run's working folder (the job-search workspace). */
export const WORKSPACE_FILE_TOOLS = ["Read(./**)", "Write(./**)", "Edit(./**)", "Glob", "Grep"];

const defaults: Record<string, string> = {
  provider: config.aiProvider,
  "claude.draft": config.claudeModels.draft,
  "claude.answer": config.claudeModels.answer,
  "claude.search": config.claudeModels.search,
  "claude.rank": config.claudeModels.rank,
  "openai.draft": config.openaiModels.draft,
  "openai.answer": config.openaiModels.answer,
  "openai.search": config.openaiModels.search,
  "openai.rank": config.openaiModels.rank,
};

const seed = db.query("INSERT OR IGNORE INTO ai_settings (key, value) VALUES (?, ?)");
for (const [key, value] of Object.entries(defaults)) seed.run(key, value);

export type AiSettings = {
  provider: AiProvider;
  models: Record<AiProvider, ModelMap>;
  available: Record<AiProvider, boolean>;
};

export function aiSettings(): AiSettings {
  const rows = db.query("SELECT key, value FROM ai_settings").all() as { key: string; value: string }[];
  const values = { ...defaults, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  const provider: AiProvider = values.provider === "openai" ? "openai" : "claude";
  return {
    provider,
    models: {
      claude: { draft: values["claude.draft"], answer: values["claude.answer"], search: values["claude.search"], rank: values["claude.rank"] },
      openai: { draft: values["openai.draft"], answer: values["openai.answer"], search: values["openai.search"], rank: values["openai.rank"] },
    },
    available: { claude: existsSync(config.claudeBin), openai: existsSync(config.codexBin) },
  };
}

export function updateAiSettings(patch: { provider?: unknown; models?: unknown }): AiSettings {
  const updates: [string, string][] = [];
  if (patch.provider !== undefined) {
    if (patch.provider !== "claude" && patch.provider !== "openai") throw new Error("Unknown AI provider");
    updates.push(["provider", patch.provider]);
  }
  if (patch.models && typeof patch.models === "object") {
    for (const provider of ["claude", "openai"] as const) {
      const models = (patch.models as any)[provider];
      if (!models || typeof models !== "object") continue;
      for (const task of ["draft", "answer", "search", "rank"] as const) {
        if (models[task] === undefined) continue;
        const model = String(models[task]).trim();
        if (!model || model.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(model)) throw new Error(`Invalid ${provider} ${task} model`);
        updates.push([`${provider}.${task}`, model]);
      }
    }
  }
  const put = db.query(`INSERT INTO ai_settings (key, value, updated_at) VALUES ($key, $value, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  db.transaction(() => { for (const [key, value] of updates) put.run({ $key: key, $value: value }); })();
  return aiSettings();
}

/** Null means the provider did not report this metric; it is not the same as zero. */
export type AiUsage = { input: number | null; output: number | null; cost?: number | null };
export type AiRunResult = { text: string; exitCode: number; error: string; usage: AiUsage; provider: AiProvider; model: string };

export function parseClaudeOutput(out: string): { text: string; usage: AiUsage } {
  try {
    const value = JSON.parse(out);
    const usage = value.usage ?? {};
    return {
      text: typeof value.result === "string" ? value.result : out,
      usage: {
        input: metric(usage.input_tokens),
        output: metric(usage.output_tokens),
        cost: metric(value.total_cost_usd),
      },
    };
  } catch { return { text: out, usage: { input: null, output: null, cost: null } }; }
}

function metric(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parseCodexOutput(out: string): { text: string; usage: AiUsage } {
  let text = "";
  const usage: AiUsage = { input: null, output: null };
  for (const line of out.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") text = event.item.text;
      const u = event.usage;
      if (u) {
        const input = metric(u.input_tokens ?? u.input), output = metric(u.output_tokens ?? u.output);
        if (input != null) usage.input = Math.max(usage.input ?? 0, input);
        if (output != null) usage.output = Math.max(usage.output ?? 0, output);
      }
    } catch {}
  }
  return { text: text || out, usage };
}

function recordUsage(provider: AiProvider, task: AiTask, model: string, usage: AiUsage, duration: number, success: boolean) {
  db.query(`INSERT INTO ai_usage (provider, task, model, input_tokens, output_tokens, cost_usd, duration_ms, success)
    VALUES ($provider, $task, $model, $input, $output, $cost, $duration, $success)`).run({
    $provider: provider, $task: task, $model: model, $input: usage.input ?? -1, $output: usage.output ?? -1,
    $cost: usage.cost ?? null, $duration: duration, $success: success ? 1 : 0,
  });
}

export function aiUsage() {
  const summary = db.query(`SELECT provider, task,
      COUNT(*) runs, SUM(success) successes,
      CASE WHEN SUM(input_tokens >= 0) = 0 THEN NULL ELSE SUM(CASE WHEN input_tokens >= 0 THEN input_tokens ELSE 0 END) END input_tokens,
      CASE WHEN SUM(output_tokens >= 0) = 0 THEN NULL ELSE SUM(CASE WHEN output_tokens >= 0 THEN output_tokens ELSE 0 END) END output_tokens,
      SUM(cost_usd) cost_usd, MAX(created_at) last_used
    FROM ai_usage WHERE created_at >= datetime('now', '-30 days') GROUP BY provider, task ORDER BY provider, task`).all();
  const daily = db.query(`SELECT date(created_at, 'localtime') day, provider, COUNT(*) runs,
      CASE WHEN SUM(input_tokens >= 0 OR output_tokens >= 0) = 0 THEN NULL ELSE
        SUM(CASE WHEN input_tokens >= 0 THEN input_tokens ELSE 0 END + CASE WHEN output_tokens >= 0 THEN output_tokens ELSE 0 END) END tokens,
      SUM(cost_usd) cost_usd
    FROM ai_usage WHERE created_at >= datetime('now', '-14 days') GROUP BY day, provider ORDER BY day`).all();
  return { summary, daily };
}

export async function runAi(opts: {
  task: AiTask;
  prompt: string;
  cwd?: string;
  mode?: "text" | "agent";
  claudeTools?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<AiRunResult> {
  opts.signal?.throwIfAborted();
  const settings = aiSettings();
  const provider = settings.provider;
  const model = settings.models[provider][opts.task];
  const bin = provider === "claude" ? config.claudeBin : config.codexBin;
  if (!existsSync(bin)) throw new Error(`${provider === "claude" ? "Claude Code" : "Codex"} CLI not found at ${bin}`);

  const cwd = opts.cwd ?? config.jobSearchDir;
  const mode = opts.mode ?? "text";
  const args = provider === "claude"
    ? [bin, "-p", opts.prompt, "--model", model, "--output-format", "json", "--no-session-persistence",
      "--permission-mode", mode === "agent" ? "acceptEdits" : "dontAsk", "--allowedTools", (opts.claudeTools ?? []).join(","),
      "--disallowedTools", SENSITIVE_READ_DENY.join(",")]
    : [bin, "exec", "--json", "--ephemeral", "--color", "never", "--skip-git-repo-check", "-C", cwd,
      ...(mode === "agent" ? ["--approve-for-me"] : ["--sandbox", "read-only"]), "--model", model, opts.prompt];

  const started = Date.now();
  const proc = Bun.spawn(args, { cwd, env: { ...process.env, PATH: AI_PATH }, stdout: "pipe", stderr: "pipe" });
  const timeout = opts.timeoutMs ?? 30 * 60_000;
  let resolveStop!: (result: [string, string, number]) => void;
  const stopped = new Promise<[string, string, number]>((resolve) => { resolveStop = resolve; });
  const stop = (message: string, code: number) => {
    resolveStop(["", message, code]);
    try { proc.kill(); } catch { /* already exited */ }
    const hardStop = setTimeout(() => { try { proc.kill(9); } catch { /* already exited */ } }, 2000);
    hardStop.unref?.();
  };
  const abort = () => stop("AI request cancelled.", 130);
  opts.signal?.addEventListener("abort", abort, { once: true });
  if (opts.signal?.aborted) abort();
  const timer = setTimeout(() => stop(`AI process timed out after ${timeout}ms`, 124), timeout);
  const output = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let value = "", bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return value + decoder.decode();
        bytes += chunk.value.byteLength;
        if (bytes > 2_000_000) { stop("AI output exceeded the size limit.", 1); return ""; }
        value += decoder.decode(chunk.value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  };
  let out = "", err = "", exitCode = 1;
  try {
    [out, err, exitCode] = await Promise.race([Promise.all([output(proc.stdout), output(proc.stderr), proc.exited]), stopped]);
  } catch (error) {
    err = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", abort);
  }
  const parsed = provider === "claude" ? parseClaudeOutput(out) : parseCodexOutput(out);
  recordUsage(provider, opts.task, model, parsed.usage, Date.now() - started, exitCode === 0);
  return { text: parsed.text, exitCode, error: err, usage: parsed.usage, provider, model };
}
