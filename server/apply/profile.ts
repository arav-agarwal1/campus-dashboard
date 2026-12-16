import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config, ROOT } from "../config";
import { MONTHS, PROFILE_GROUPS, type EditableProfile, type ProfileValues } from "./profile-fields";
import type { Applicant } from "./types";

type ProfileRecord = Record<string, unknown>;

export class ApplicantProfileError extends Error {
  constructor(message: string, readonly status: 400 | 409 = 400) { super(message); }
}

function savedProfile(): { raw: ProfileRecord; revision: string | null } {
  if (!existsSync(config.applicantFile)) return { raw: {}, revision: null };
  const text = readFileSync(config.applicantFile, "utf8");
  const raw = JSON.parse(text);
  if (!raw || Array.isArray(raw) || typeof raw !== "object") throw new ApplicantProfileError("The saved applicant profile must be a JSON object.");
  return { raw, revision: createHash("sha256").update(text).digest("hex") };
}

function fieldValue(record: ProfileRecord, key: string) {
  const [parent, child] = key.split(".");
  const value = record[parent!];
  return child && value && typeof value === "object" ? (value as ProfileRecord)[child] : value;
}

export function editableProfile(): EditableProfile {
  const { raw, revision } = savedProfile();
  const values: ProfileValues = {};
  for (const { fields } of PROFILE_GROUPS) for (const field of fields) {
    const value = fieldValue(raw, field.key);
    if (typeof value === "string" || typeof value === "boolean") values[field.key] = value;
  }
  if (config.applyEmail) values.email = config.applyEmail;
  return { values, revision, emailOverride: !!config.applyEmail };
}

export function updateApplicantProfile(input: unknown): EditableProfile {
  if (!input || typeof input !== "object") throw new ApplicantProfileError("Send the applicant profile fields.");
  const { values, revision } = input as Partial<EditableProfile>;
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new ApplicantProfileError("Send the applicant profile fields.");
  const stored = savedProfile();
  if (stored.revision !== revision) throw new ApplicantProfileError("Your profile changed. Reload it before saving.", 409);

  const updated: ProfileRecord = { ...stored.raw };
  for (const { fields } of PROFILE_GROUPS) for (const field of fields) {
    const value = values[field.key];
    if (field.key === "email" && config.applyEmail) continue;
    if (field.type === "boolean") {
      if (typeof value !== "boolean") throw new ApplicantProfileError(`Choose yes or no for ${field.label}.`);
      updated[field.key] = value;
      continue;
    }
    const text = typeof value === "string" ? value.trim() : "";
    if (field.required && !text) throw new ApplicantProfileError(`Enter ${field.label.toLowerCase()}.`);
    if (text.length > 300) throw new ApplicantProfileError(`${field.label} is too long.`);
    if (text && field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new ApplicantProfileError("Enter a valid application email.");
    if (text && field.type === "year" && !/^20\d{2}$/.test(text)) throw new ApplicantProfileError("Enter a four-digit graduation year.");
    if (text && field.type === "month" && !MONTHS.some((month) => month.toLowerCase() === text.toLowerCase() || month.slice(0, 3).toLowerCase() === text.toLowerCase())) {
      throw new ApplicantProfileError("Choose a graduation month.");
    }
    if (text && field.type === "date") {
      const date = new Date(`${text}T00:00:00Z`);
      if (!/^20\d{2}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== text) {
        throw new ApplicantProfileError("Enter a valid co-op start date.");
      }
    }
    const [parent, child] = field.key.split(".");
    if (child) {
      const previous = updated[parent!];
      updated[parent!] = { ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}), [child]: text };
    } else updated[field.key] = text;
  }

  const temp = `${config.applicantFile}.${randomUUID()}.tmp`;
  mkdirSync(dirname(config.applicantFile), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(temp, JSON.stringify(updated, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, config.applicantFile);
  } finally { rmSync(temp, { force: true }); }
  return editableProfile();
}

/** data/applicant.json (private, git-ignored), falling back to the committed example so the app still runs. */
export function loadApplicant(): { applicant: Applicant; isExample: boolean } {
  const file = existsSync(config.applicantFile) ? config.applicantFile : join(ROOT, "applicant.example.json");
  const applicant = JSON.parse(readFileSync(file, "utf8")) as Applicant;
  if (config.applyEmail) applicant.email = config.applyEmail;
  return { applicant, isExample: file !== config.applicantFile };
}

/** Per-job tweaks: "How did you hear about us?" follows where the posting was found. */
export function applicantFor(portal: string | null | undefined, gradOverride?: string | null): Applicant {
  let { applicant } = loadApplicant();
  const grad = gradOverride?.match(/^(January|February|March|April|May|June|July|August|September|October|November|December) (20\d{2})$/);
  if (grad) applicant = { ...applicant, education: { ...applicant.education, gradMonth: grad[1]!, gradYear: grad[2]! } };
  if (portal && /linkedin/i.test(portal)) return { ...applicant, howDidYouHear: "LinkedIn" };
  return applicant;
}
