import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config";
import { parseProtectedExperience, protectedExperiencePrompt, type ProtectedExperience } from "../candidate-profile";
import { verifyResumePageFill, verifyResumeSource } from "./resume-template";

const template = readFileSync(join(ROOT, "examples/templates/cv/us-onepage/template.tex"), "utf8");
const body = String.raw`\begin{document}
\headerblock{Example}{City, ST}
\section{Education}
\entry{Example University}{Expected December 2029}{Computer Science}{City, ST}
\section{Experience}
\entry{Northwind Robotics}{Jun 2026 -- Present}{AI Operations Intern}{Remote}
\begin{itemize}
\item Built a maintenance assistant used every week since launch that saves technicians 2+ hours a week.
\end{itemize}
\entry{Example State University IT}{Jan 2026 -- May 2026}{Student Developer}{City, ST}
\begin{itemize}
\item Cut page load time by 40\% for 3,000 students.
\end{itemize}
\section{Technical Skills}
\skillrow{Languages}{Python}
\end{document}`;
const source = template.split("\\begin{document}")[0] + body;
const rules: ProtectedExperience[] = [{
  employer: "Northwind Robotics", title: "AI Operations Intern", lead: true,
  allowedPhrases: ["2+ hours a week", "every week since launch"], internalNames: ["Project Atlas", "NW-Insight"],
}];

test("checks the active resume format and protected-experience limits", () => {
  expect(() => verifyResumeSource(source, template, "December 2029", rules)).not.toThrow();
  expect(() => verifyResumeSource(source, template, "May 2028", rules)).toThrow("Expected May 2028");
  expect(() => verifyResumeSource(source.replace("letterpaper]{article}", "a4paper]{moderncv}"), template)).toThrow("preamble");
  expect(() => verifyResumeSource(source.replace("saves technicians 2+ hours a week", "used 31 internal tools"), template, null, rules)).toThrow("Northwind Robotics metrics");
});

test("figures in other employers' entries are not limited, and no rules means no limits", () => {
  expect(() => verifyResumeSource(source.replace("saves technicians 2+ hours a week", "used 31 internal tools"), template)).not.toThrow();
});

test("a protected employer listed with lead must come first and keep its title", () => {
  const swapped = source.replace("\\entry{Northwind Robotics}{Jun 2026 -- Present}{AI Operations Intern}{Remote}", "\\entry{Northwind Robotics}{Jun 2026 -- Present}{Intern}{Remote}");
  expect(() => verifyResumeSource(swapped, template, null, rules)).toThrow('Use the title "AI Operations Intern"');
  const missing = source.replace("\\entry{Northwind Robotics}", "\\entry{Contoso}");
  expect(() => verifyResumeSource(missing, template, null, rules)).toThrow("Lead Experience with the Northwind Robotics entry");
  expect(() => verifyResumeSource(missing, template, null, [{ ...rules[0]!, lead: false }])).not.toThrow();
});

test("technology names with a digit are not metrics, but real figures and internal names still fail with what was found", () => {
  const withBullet = (text: string) => source.replace("Built a maintenance assistant used every week since launch that saves technicians 2+ hours a week.", text);
  const ok = "Published data through Azure Data Lake (ADLS Gen2) to Databricks using Python 3 and GPT-4o; used every week since launch, saving technicians 2+ hours a week.";
  expect(() => verifyResumeSource(withBullet(ok), template, null, rules)).not.toThrow();
  expect(() => verifyResumeSource(withBullet("Cut latency to p95 under 100ms."), template, null, rules)).toThrow(/found: 95, 100ms/);
  expect(() => verifyResumeSource(withBullet("Saves staff 40\\% of review time."), template, null, rules)).toThrow(/found: 40/);
  expect(() => verifyResumeSource(withBullet("Built Project Atlas on ADLS Gen2."), template, null, rules)).toThrow(/found: Project Atlas/);
});

test("protected-experience rules are read from the profile's fenced block", () => {
  const profile = readFileSync(join(ROOT, "examples/profile.example.md"), "utf8");
  expect(parseProtectedExperience(profile)).toEqual(rules.map((rule) => ({ ...rule })));
  expect(parseProtectedExperience("# Profile\nno rules here")).toEqual([]);
  expect(parseProtectedExperience("```json protected-experience\nnot json\n```")).toEqual([]);
  expect(protectedExperiencePrompt(rules)).toContain('never mention "Project Atlas", "NW-Insight"');
});

test("requires near-full page coverage without crowding the template bottom margin", () => {
  const bbox = (bottom: number) => `<page height="792"><word xMin="40" yMax="56">Name</word><word xMin="40" yMax="${bottom}">Last</word></page>`;
  expect(() => verifyResumePageFill(bbox(719))).toThrow("more than one inch");
  expect(() => verifyResumePageFill(bbox(742))).not.toThrow();
  expect(() => verifyResumePageFill(bbox(760))).toThrow("bottom margin");
});
