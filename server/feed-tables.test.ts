import { expect, test } from "bun:test";
import { parseGetroPage, parseInternListPage, parseJobright, parseSpeedyApply, parseStartupList } from "./feed-tables";

const now = new Date("2026-12-11T12:00:00Z");

const speedy = `
| Company | Position | Location | Salary | Posting | Age |
|---|---|---|---|---|---|
| <a href="https://about.meta.com"><strong>Meta</strong></a> | Research Scientist Intern - PhD | Redmond, WA +1 | $50/hr | <a href="https://www.metacareers.com/jobs/1"><img src="x" alt="Apply"/></a> | 3d |
| <a href="https://x.com"><strong>Acme &amp; Co</strong></a> | Fall 2027 ML Intern | Boston, MA | $40/hr | <a href="https://acme.example/2"><img/></a> | 1d |

| Company | Position | Location | Posting | Age |
|---|---|---|---|---|
| <a href="https://nuclear.example"><strong>The Nuclear Company</strong></a> | Summer 2027 AI Applied Research Intern | Washington, DC | <a href="https://job-boards.greenhouse.io/n/jobs/5"><img/></a> | 118d |
`;

test("speedyapply tables parse in both column layouts and drop other seasons", () => {
  const jobs = parseSpeedyApply(speedy, now);
  expect(jobs.map((j) => j.company_name)).toEqual(["Meta", "The Nuclear Company"]);
  expect(jobs[0]).toMatchObject({ title: "Research Scientist Intern - PhD", url: "https://www.metacareers.com/jobs/1", locations: ["Redmond, WA"],
    date_posted: "2026-12-08", pay: "$50/hr", salaryRange: { min: 50, max: 50, interval: "hour" }, terms: ["Summer 2027"] });
  expect(jobs[1]).toMatchObject({ date_posted: "2026-08-15", locations: ["Washington, DC"] });
});

const jobright = `
| Company | Job Title | Location | Work Model | Date Posted |
| ----- | --------- |  --------- | ---- | ------- |
| **[Shield](https://shield.ai)** | **[Summer 2027 - Software Engineer Intern](https://jobright.ai/jobs/info/abc123?utm_campaign=1079&utm_source=git)** | San Diego, CA, United States | On Site | Dec 11 |
| **[Drive Medical](http://www.drivemedical.com/)** | **[Intern I](https://jobright.ai/jobs/info/def456?utm_source=git)** | Somerset, PA, United States | On Site | Dec 11 |
| **[Qualcomm](http://www.qualcomm.com)** | **[FY27 Intern - GPU Compiler](https://jobright.ai/jobs/info/ghi789?utm_source=git)** | Markham, ON, Canada | Hybrid | Dec 30 |
| **[Acme](http://acme.example)** | **[Fall 2027 Intern](https://jobright.ai/jobs/info/jkl012)** | Austin, TX, United States | Remote | Dec 10 |
`;

test("jobright rows keep only 2027 postings, clean the link and infer the posting year", () => {
  const jobs = parseJobright(jobright, now);
  expect(jobs.map((j) => j.company_name)).toEqual(["Shield", "Qualcomm"]);
  expect(jobs[0]).toMatchObject({ url: "https://jobright.ai/jobs/info/abc123", locations: ["San Diego, CA, United States"], date_posted: "2026-12-11", workplaceType: "OnSite" });
  expect(jobs[1]!.date_posted).toBe("2025-12-30"); // a future date means last year
});

test("a continuation company cell inherits the company from the row above", () => {
  const md = `| Company | Job Title | Location | Work Model | Date Posted |\n|---|---|---|---|---|\n| **[Acme](https://acme.example)** | **[Data Intern 2027](https://jobright.ai/jobs/info/a?x=1)** | Austin, TX | Hybrid | Dec 10 |\n| ↳ | **[ML Intern 2027](https://jobright.ai/jobs/info/b?x=1)** | Austin, TX | Hybrid | Dec 10 |\n`;
  expect(parseJobright(md, new Date("2026-12-11T00:00:00Z")).map((job) => job.company_name)).toEqual(["Acme", "Acme"]);
});

test("a startup internship list reads company, role link, place and date", () => {
  const md = `| Company | Role | Location | Posted |\n| --- | --- | --- | --- |\n| [Antares](https://www.remjobs.works/company/antares) | [Directed Energy Intern - Summer 2027](https://www.remjobs.works/job/antares/x-1) | Los Angeles, United States | 2026-12-11 |\n| [Acme](https://www.remjobs.works/company/acme) | [Fall 2026 Intern](https://www.remjobs.works/job/acme/y-2) | Austin, United States | 2026-12-10 |\n`;
  const jobs = parseStartupList(md);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ company_name: "Antares", title: "Directed Energy Intern - Summer 2027", url: "https://www.remjobs.works/job/antares/x-1", date_posted: "2026-12-11" });
});

test("a VC job board page yields employer links, funding stage, pay and a United States marker for remote roles", () => {
  const found = [
    { id: "1", title: "Software Engineering Intern", url: "https://boards.greenhouse.io/nova/jobs/9", locations: ["Remote"], searchableLocations: ["United States", "North America"], createdAt: 1797014664,
      compensationPublic: true, compensationAmountMinCents: 4000, compensationAmountMaxCents: 5000, compensationCurrency: "USD", compensationPeriod: "hour", organization: { name: "Nova", stage: "seed" } },
    { id: "2", title: "Data Intern", url: "https://example.test/j/2", locations: ["Berlin, Germany"], searchableLocations: ["Germany"], createdAt: 1797014664, organization: { name: "Berlin Co", stage: "series_c" } },
    { id: "3", url: "https://example.test/j/3", organization: { name: "No title" } },
  ];
  const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialState: { jobs: { found } } } } })}</script></html>`;
  const jobs = parseGetroPage(html);
  expect(jobs).toHaveLength(2);
  expect(jobs[0]).toMatchObject({ company_name: "Nova", title: "Software Engineering Intern", url: "https://boards.greenhouse.io/nova/jobs/9", company_stage: "startup", locations: ["Remote", "United States"] });
  expect((jobs[0] as any).salaryRange).toMatchObject({ min: 40, max: 50, interval: "hour" });
  expect(jobs[1]).toMatchObject({ company_stage: "growth", locations: ["Berlin, Germany"] });
  expect(parseGetroPage("<html>no data</html>")).toEqual([]);
});

test("an intern-list category page yields Jobright links without tracking, split places, pay, and a size-based stage", () => {
  const initialJobs = [
    { id: "a", title: "Embedded Systems Intern - Summer 2027", company: "Terranova", location: "Berkeley, CA; Austin, TX", salary: "$25-$35/hr", postedDate: 1797088867000,
      applyUrl: "https://jobright.ai/jobs/info/a?utm_source=1099&utm_campaign=Software%20Engineering", workModel: "On Site", companySize: "11-50", qualifications: "Pursuing a bachelor's degree" },
    { id: "b", title: "Intern", company: "BigCo", location: "Atlanta, GA", salary: "N/A", postedDate: 1797088867000, applyUrl: "https://jobright.ai/jobs/info/b?utm_source=1", companySize: "10000+" },
    { id: "c", title: "Intern", company: "Elsewhere", applyUrl: "https://example.com/c" },
  ];
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialJobs } } })}</script>`;
  const jobs = parseInternListPage(html);
  expect(jobs).toHaveLength(2);
  expect(jobs[0]).toMatchObject({ company_name: "Terranova", url: "https://jobright.ai/jobs/info/a", locations: ["Berkeley, CA", "Austin, TX"], pay: "$25-$35/hr",
    workplaceType: "OnSite", company_stage: "startup", date_posted: 1797088867000, description: "Pursuing a bachelor's degree" });
  expect(jobs[1]).toMatchObject({ company_stage: undefined, pay: undefined });
  expect(parseInternListPage("<html></html>")).toEqual([]);
});
