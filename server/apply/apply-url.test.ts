import { expect, test } from "bun:test";
import { bestMatch, buildPosting, exactPosting, formUrl, isJobBoard, postingIdentity, postingText, slugGuesses, titleScore } from "./apply-url";
import { reusableAnswers } from "./autofill";

test("recognizes the same requisition across posting and application URLs", () => {
  const id = "0f8e3c1a-1b2c-4d5e-8f90-123456789abc";
  expect(postingIdentity(`https://jobs.lever.co/acme/${id}?utm_source=linkedin`))
    .toBe(postingIdentity(`https://jobs.lever.co/acme/${id}/apply`));
  expect(postingIdentity("https://example.org/jobs?id=2"))
    .not.toBe(postingIdentity("https://example.org/jobs?id=3"));
});

test("requires a unique title and location match for inferred destinations", () => {
  const jobs = [
    { title: "Software Engineer Intern", url: "https://jobs.example/1", locations: ["Atlanta, GA"] },
    { title: "Software Engineer Intern", url: "https://jobs.example/2", locations: ["New York, NY"] },
  ];
  expect(exactPosting("Software Engineer Intern", "New York, NY", jobs)).toEqual(jobs[1]);
  expect(exactPosting("Software Engineer Intern", null, jobs)).toBeNull();
  expect(exactPosting("Software Engineer Intern", "Atlanta, GA", [...jobs, { ...jobs[0], url: "https://jobs.example/3" }])).toBeNull();
});

test("uses a source-provided ATS destination and preserves the full employer posting", async () => {
  const listing = "https://www.linkedin.com/jobs/view/15";
  const url = "https://job-boards.greenhouse.io/acme/jobs/123";
  const fetched: string[] = [];
  const fetcher: typeof fetch = (async (input: string) => {
    fetched.push(input);
    return Response.json({ title: "Software Intern", absolute_url: url, location: { name: "Atlanta, GA" },
      content: "&lt;p&gt;Build software&lt;/p&gt;&lt;p&gt;Learn robotics&lt;/p&gt;",
      pay_input_ranges: [{ min_cents: 2500, max_cents: 3100, currency_type: "USD", interval: "hour" }] });
  }) as unknown as typeof fetch;
  const result = await buildPosting({ company: "Acme", title: "Software Intern", url: listing, postingUrl: url }, fetcher);
  expect(fetched).toEqual(["https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?pay_transparency=true"]);
  expect(result).toMatchObject({ discoveryUrl: listing, postingUrl: url, applyUrl: url, status: "verified",
    route: "employer", description: "Build software\nLearn robotics", payDetails: { min: 25, max: 31, period: "hour" } });
});

test("reports a closed direct requisition and leaves manual listings on the board", async () => {
  const url = "https://job-boards.greenhouse.io/acme/jobs/123";
  const closed = await buildPosting({ company: "Acme", title: "Intern", url }, (async () => new Response("", { status: 410 })) as unknown as typeof fetch);
  expect(closed).toMatchObject({ status: "closed", applyUrl: null });
  const manual = await buildPosting({ company: "Acme", title: "Intern", url: "https://www.linkedin.com/jobs/view/15", manual: true },
    (() => { throw Error("manual listing should not be fetched"); }) as unknown as typeof fetch);
  expect(manual).toMatchObject({ route: "manual", applyUrl: null });
  expect(postingText("<script>alert(1)</script><p>Requirements</p><ul><li>C++</li></ul>")).toBe("Requirements\n• C++");
});

test("job boards are told apart from employer and ATS pages", () => {
  expect(isJobBoard("https://www.linkedin.com/jobs/view/123")).toBe(true);
  expect(isJobBoard("https://uk.linkedin.com/jobs/view/123")).toBe(true);
  expect(isJobBoard("https://www.adzuna.com/details/1")).toBe(true);
  expect(isJobBoard("https://job-boards.greenhouse.io/acmerobotics/jobs/1")).toBe(false);
  expect(isJobBoard("https://careers.example.test/jobs/1")).toBe(false);
});

test("Lever and Ashby postings open their application form", () => {
  const id = "0f8e3c1a-1b2c-4d5e-8f90-123456789abc";
  expect(formUrl(`https://jobs.lever.co/acme/${id}`)).toBe(`https://jobs.lever.co/acme/${id}/apply`);
  expect(formUrl(`https://jobs.ashbyhq.com/acme/${id}`)).toBe(`https://jobs.ashbyhq.com/acme/${id}/application`);
  expect(formUrl(`https://jobs.lever.co/acme/${id}/apply`)).toBe(`https://jobs.lever.co/acme/${id}/apply`);
  expect(formUrl("https://jobs.lever.co/acme")).toBe("https://jobs.lever.co/acme");
});

test("board slugs come from the company name without suffixes", () => {
  expect(slugGuesses("Acme Robotics, Inc. (YC W25)")).toEqual(["acmerobotics", "acme-robotics", "acme"]);
  expect(slugGuesses("Globex Technologies")).toEqual(["globextechnologies", "globex-technologies", "globex"]);
  expect(slugGuesses("Initech")).toEqual(["initech"]);
});

test("the closest title wins and weak matches are ignored", () => {
  const postings = [
    { title: "Software Engineer, Backend", url: "https://example.test/1" },
    { title: "Software Engineering Intern, Summer 2027", url: "https://example.test/2" },
    { title: "Machine Learning Intern", url: "https://example.test/3" },
  ];
  expect(bestMatch("Software Engineering Intern - Summer 2027", postings)?.url).toBe("https://example.test/2");
  expect(bestMatch("Product Designer", postings)).toBeNull();
  expect(titleScore("ML Intern", "ML Intern")).toBe(1);
});

test("autofill reuses approved answers, most specific scope first", () => {
  const entry = (id: number, question: string, answer: string, company = "", role = "", reusable = true) => ({ id, question, answer, company, role, reusable });
  const bank = [
    entry(1, "Why do you want to work here?", "General answer"),
    entry(2, "Why do you want to work here?", "Acme answer", "Acme Robotics"),
    entry(3, "Anything else?", "Not reusable", "", "", false),
    entry(4, "Favorite project?", "Globex only", "Globex"),
  ];
  expect(reusableAnswers(bank, { company: "Acme Robotics", title: "Intern" })).toEqual({ "Why do you want to work here?": "Acme answer" });
  expect(reusableAnswers(bank, null)).toEqual({ "Why do you want to work here?": "General answer" });
});
