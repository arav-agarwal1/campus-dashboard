/**
 * The job-search workspace (JOB_SEARCH_DIR) holds the application tracker, job_scraper/ state, cv/ and cover_letters/.
 * On first use it is created and seeded from examples/: the one-page resume template and the example feed rules.
 * Existing files are never overwritten, so an existing workspace (or a checkout of an agent job-search framework) is left as it is.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { config, ROOT } from "./config";

const SEED: [from: string, to: string][] = [
  ["examples/templates/cv/us-onepage/template.tex", "templates/cv/us-onepage/template.tex"],
  ["examples/templates/cv/us-onepage/TEMPLATE.md", "templates/cv/us-onepage/TEMPLATE.md"],
  ["examples/job_scraper/freshness.json", "job_scraper/freshness.json"],
  ["examples/job_scraper/interview_screens.json", "job_scraper/interview_screens.json"],
];

export function ensureJobSearchWorkspace(directory = config.jobSearchDir) {
  for (const folder of ["job_scraper", "cv", "cover_letters"]) mkdirSync(join(directory, folder), { recursive: true });
  for (const [from, to] of SEED) {
    const source = join(ROOT, from), target = join(directory, to);
    if (existsSync(target) || !existsSync(source)) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}
