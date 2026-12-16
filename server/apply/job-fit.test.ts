import { expect, test } from "bun:test";
import type { Applicant } from "./types";
import { explainJobFit, graduationRetry } from "./job-fit";

const profile = { education: { gradMonth: "May", gradYear: "2028" }, coOpAvailableFrom: "2028-05-15" } as Applicant;

test("fit shows dated conflicts and source evidence", () => {
  const fit = explainJobFit({
    title: "Robotics Engineer Co-op", description: "Graduation date: between August 2027 and June 2028. Start date: March 2028.", ai_engineering: false,
  }, profile);
  expect(fit.focus).toEqual(["co_op"]);
  expect(fit.graduation.state).toBe("matches");
  expect(fit.coOp.state).toBe("conflict");
  expect(fit.coOp.posting).toBe("Start date: March 2028");
});

test("fit leaves ambiguous availability and absent profile evidence unresolved", () => {
  const job = { title: "AI Engineer Co-op", description: "Graduating between May 2027 and July 2028. Start date: May 2028.", ai_engineering: true };
  expect(explainJobFit(job, profile).coOp.state).toBe("unknown");
  expect(explainJobFit(job, null).graduation.state).toBe("unknown");
  expect(explainJobFit({ ...job, title: "Technology Consulting Intern", description: "", ai_engineering: false }, profile).focus).toEqual(["consulting"]);
});

test("focus covers the profile's role types", () => {
  const focus = (title: string, company = "Initech") => explainJobFit({ title, company, description: "", ai_engineering: false }, profile).focus;
  expect(focus("AI Solutions Engineer Intern")).toEqual(["ai_engineering", "ai_solutions"]);
  expect(focus("Data Engineering Intern")).toEqual(["data"]);
  expect(focus("Machine Learning Intern")).toEqual(["ai_engineering"]);
  expect(focus("Software Engineering Co-Op")).toEqual(["software", "co_op"]);
  expect(focus("Software Intern", "Acme Sports Labs")).toEqual(["sports", "software"]);
  expect(focus("Credit Risk Analyst Intern")).toEqual(["data", "fintech"]);
  expect(focus("Associate Product Manager Intern")).toEqual(["product"]);
  expect(focus("Computer Vision Intern")).toEqual(["vision"]);
  expect(focus("Robotics Engineer Intern")).toEqual([]);
});

test("graduation windows with seasons suggest dates that fit", async () => {
  const { fittingGradDates } = await import("./job-fit");
  expect(fittingGradDates("The posting requires graduation between spring 2027 and summer 2028, so a December 2029 graduate is ineligible").options).toEqual(["May 2028"]);
  expect(fittingGradDates("Candidates graduating between December 2027 and December 2028").options).toEqual(["May 2028", "December 2028"]);
  expect(fittingGradDates("Must be graduating between May 2026 and June 2027").options).toEqual([]);
  expect(fittingGradDates("no window here").window).toBeNull();
  const dec29 = { education: { gradMonth: "December", gradYear: "2029" } } as Applicant;
  const fit = explainJobFit({ title: "Data Intern", description: "Expected graduation between fall 2027 and fall 2028.", ai_engineering: false }, dec29);
  expect(fit.graduation.state).toBe("conflict");
  expect(fit.graduation.alternatives).toEqual(["May 2028", "December 2028"]);
});

test("dash ranges and open-ended graduation deadlines", async () => {
  const { fittingGradDates } = await import("./job-fit");
  expect(fittingGradDates("Requires expected graduation Dec 2027 - June 2028 (the candidate graduates December 2029)").options).toEqual(["May 2028"]);
  expect(fittingGradDates("Requires degree awarded before July 2028 (graduation window)").options).toEqual(["May 2028"]);
  expect(fittingGradDates("Must be graduating by December 2028").options).toEqual(["May 2028", "December 2028"]);
});

test("retry dates are available after technical failures and follow a verified posting window", () => {
  expect(graduationRetry(null, "Claude Code needs you to sign in again").options).toEqual(["December 2029", "May 2028", "December 2028"]);
  expect(graduationRetry("Graduating between December 2027 and June 2028.", "Draft failed")).toMatchObject({
    options: ["May 2028"], showSkipped: true,
  });
  expect(graduationRetry(null, "Must graduate by December 2028").options).toEqual(["May 2028", "December 2028"]);
  expect(graduationRetry("Graduating between May 2026 and June 2027.").options).toEqual([]);
});
