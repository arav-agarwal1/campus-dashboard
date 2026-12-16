/**
 * The candidate profile: a Markdown file (PROFILE_PATH, see examples/profile.example.md) that the AI ranker and the
 * application drafter read. It can carry "protected experience" rules in a fenced ```json protected-experience block:
 * employers whose resume bullets may only state approved figures and must never name internal projects or tools.
 */
import { existsSync, readFileSync } from "node:fs";
import { config } from "./config";

export type ProtectedExperience = {
  /** Organization exactly as written in the resume's \entry{...}. */
  employer: string;
  /** Job title that must appear in that entry. */
  title?: string;
  /** This entry must be the first one under Experience. */
  lead?: boolean;
  /** The only phrases containing figures that may appear in its bullets. */
  allowedPhrases?: string[];
  /** Internal project or tool names that must never appear. */
  internalNames?: string[];
};

const BLOCK = /```json\s+protected-experience\s*\n([\s\S]*?)```/;

export function readProfile(path = config.profilePath): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item.trim()) : [];

/** Protected-experience rules from the profile. A malformed block yields no rules rather than failing every draft. */
export function parseProtectedExperience(markdown: string): ProtectedExperience[] {
  const block = BLOCK.exec(markdown)?.[1];
  if (!block) return [];
  try {
    const parsed = JSON.parse(block);
    return (Array.isArray(parsed) ? parsed : []).flatMap((rule: any) => {
      if (!rule || typeof rule.employer !== "string" || !rule.employer.trim()) return [];
      return [{ employer: rule.employer.trim(), title: typeof rule.title === "string" ? rule.title.trim() || undefined : undefined, lead: rule.lead === true,
        allowedPhrases: strings(rule.allowedPhrases), internalNames: strings(rule.internalNames) }];
    });
  } catch { return []; }
}

export const protectedExperience = (path = config.profilePath) => parseProtectedExperience(readProfile(path));

/** The profile text for a prompt, without the machine-readable rule block (the rules are restated in words where they apply). */
export function profileForPrompt(markdown = readProfile(), limit = 24_000): string {
  return markdown.replace(BLOCK, "").trim().slice(0, limit);
}

/** The protected-experience rules in words, for the drafter's prompt. */
export function protectedExperiencePrompt(rules: ProtectedExperience[]): string {
  return rules.map((rule) => {
    const parts = [`for ${rule.employer}${rule.title ? ` (${rule.title})` : ""}`];
    if (rule.lead) parts.push("keep it as the first Experience entry");
    parts.push(rule.allowedPhrases?.length ? `the only figures allowed in its bullets are: ${rule.allowedPhrases.map((p) => `"${p}"`).join(", ")}` : "use no figures in its bullets");
    if (rule.internalNames?.length) parts.push(`never mention ${rule.internalNames.map((n) => `"${n}"`).join(", ")}`);
    return `- Protected experience ${parts.join("; ")}. These rules override the rest of the profile, examples and older drafts, and apply to the cover letter too.`;
  }).join("\n");
}
