import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../config";
import { freshJobs, type RankedJob } from "./jobs";

let dir = "";
const original = config.jobSearchDir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "screens-"));
  mkdirSync(join(dir, "job_scraper"));
  writeFileSync(join(dir, "job_scraper", "interview_screens.json"), JSON.stringify({
    penalty: 15,
    generic_swe_titles: "\\bsoftware engineer(ing)?\\b",
    ai_titles: "\\b(ai|ml)\\b",
    leetcode_heavy_employers: ["Globex"],
  }));
  (config as { jobSearchDir: string }).jobSearchDir = dir;
});
afterAll(() => {
  (config as { jobSearchDir: string }).jobSearchDir = original;
  rmSync(dir, { recursive: true, force: true });
});

const today = new Date().toISOString().slice(0, 10);
const job = (key: string, company: string, title: string, score: number): RankedJob => ({
  key, title, company, url: `https://example.com/${key}`, first_seen: today, status: "ranked", portal: "test",
  rank_score: score, rank_verdict: null, rank_date: today, posted: today, location: null, pay: null, description: null,
  rank_note: null, ai_engineering: false, rank_ineligible: false, grad_blocked: null,
});

test("drops generic software roles at screen-heavy employers and moves their other roles down", () => {
  const out = freshJobs([
    job("a", "Globex Corporation", "Software Engineering Intern", 90),
    job("b", "Globex", "Data Analyst Intern", 80),
    job("c", "Initech", "Software Engineering Intern", 70),
    job("d", "Globex", "Software Engineer Intern, AI Platform", 60),
    job("e", "Globex", "AI Engineer Intern", 75),
  ]);
  // b loses 15 points (80 -> 65); AI titles keep their score.
  expect(out.map((j) => j.key)).toEqual(["e", "c", "b", "d"]);
  expect(out.find((j) => j.key === "d")?.leetcode).toBe(true);
  expect(out.find((j) => j.key === "b")?.leetcode).toBe(true);
  expect(out.find((j) => j.key === "c")?.leetcode).toBe(false);
});
