import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";

const categories = ["school", "project", "role", "club", "preference"] as const;
const sources = ["manual", "chatgpt", "claude"] as const;

type MemoryContent = {
  category: typeof categories[number];
  source: typeof sources[number];
  title: string;
  details: string;
  effectiveDate: string;
  active: boolean;
};
type MemoryEntry = MemoryContent & { id: string; createdAt: string; updatedAt: string };

const memoryPath = () => join(config.jobSearchDir, "job_scraper", "profile_updates.json");

export function readProfileMemory(): MemoryEntry[] {
  try {
    const entries = JSON.parse(readFileSync(memoryPath(), "utf8"));
    if (!Array.isArray(entries)) throw new Error("The profile memory file must contain a list of entries.");
    return entries;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

export class ProfileMemoryError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message); }
}

export function saveProfileMemory(input: unknown, id?: string): MemoryEntry[] {
  if (!input || typeof input !== "object") throw new ProfileMemoryError("Enter a title and profile details.");
  const body = input as Partial<MemoryEntry>;
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const details = typeof body.details === "string" ? body.details.trim() : "";
  if (!title || title.length > 120 || !details || details.length > 3000) {
    throw new ProfileMemoryError("Enter a title (up to 120 characters) and details (up to 3,000 characters).");
  }
  if (!body.category || !categories.includes(body.category) || !body.source || !sources.includes(body.source)) {
    throw new ProfileMemoryError("Choose a category and source.");
  }
  const effectiveDate = body.effectiveDate ?? "";
  if (typeof effectiveDate !== "string") throw new ProfileMemoryError("Enter a valid effective date or leave it blank.");
  if (effectiveDate) {
    const date = new Date(`${effectiveDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== effectiveDate) {
      throw new ProfileMemoryError("Enter a valid effective date or leave it blank.");
    }
  }
  const entries = readProfileMemory();
  const previous = id ? entries.find((entry) => entry.id === id) : undefined;
  if (id && !previous) throw new ProfileMemoryError("That profile entry could not be found.", 404);
  if (previous && previous.updatedAt !== body.updatedAt) {
    throw new ProfileMemoryError("This entry changed. Reload the profile before editing it again.", 409);
  }
  const now = new Date().toISOString();
  const entry: MemoryEntry = {
    id: previous?.id ?? randomUUID(), createdAt: previous?.createdAt ?? now, updatedAt: now,
    title, details, effectiveDate, category: body.category, source: body.source, active: body.active !== false,
  };
  const updated = [entry, ...entries.filter((item) => item.id !== entry.id)];
  const file = memoryPath();
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(updated, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    try { unlinkSync(temp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return updated;
}
