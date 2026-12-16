import { describe, expect, test } from "bun:test";
import { type AppLite, type MailLite, classifyEmail, matchApp, suggestUpdates } from "./status";

const mail = (over: Partial<MailLite> = {}): MailLite => ({
  id: "m1",
  from_addr: "Recruiter <recruiter@acme.com>",
  subject: "",
  snippet: "",
  date: "2026-12-01T10:00:00Z",
  ...over,
});

const app = (over: Partial<AppLite> = {}): AppLite => ({
  company: "Acme",
  role: "Software Engineer Intern",
  status: "applied",
  source: "test",
  last_update: "2026-11-01",
  ...over,
});

describe("classifyEmail", () => {
  test("rejected", () => {
    const r = classifyEmail(mail({ subject: "Your application", snippet: "Unfortunately, we will not be moving forward." }));
    expect(r?.status).toBe("rejected");
  });

  test("offer", () => {
    const r = classifyEmail(mail({ subject: "Offer for Software Engineer Intern", snippet: "We are pleased to offer you a role." }));
    expect(r?.status).toBe("offer");
  });

  test("interview invitation", () => {
    const r = classifyEmail(mail({ subject: "Invitation to interview", snippet: "Please pick a slot." }));
    expect(r?.status).toBe("interview");
  });

  test("interview via scheduling and online assessments", () => {
    expect(classifyEmail(mail({ snippet: "Please schedule a call with our team." }))?.status).toBe("interview");
    expect(classifyEmail(mail({ snippet: "Complete your HireVue interview by Friday." }))?.status).toBe("interview");
  });

  test("applied receipt", () => {
    const r = classifyEmail(mail({ subject: "Thank you for applying to Acme" }));
    expect(r?.status).toBe("applied");
    expect(r?.reason).toContain("Thank you for applying");
  });

  test("first match wins: rejection beats interview wording", () => {
    const r = classifyEmail(mail({ snippet: "Unfortunately we will not be moving forward. We will not schedule an interview." }));
    expect(r?.status).toBe("rejected");
  });

  test("first match wins: offer beats interview wording", () => {
    const r = classifyEmail(mail({ subject: "Congratulations on your offer!", snippet: "Let's schedule a call to discuss." }));
    expect(r?.status).toBe("offer");
  });

  test("marketing digests return null even when they contain status wording", () => {
    expect(classifyEmail(mail({ from_addr: "LinkedIn Jobs <jobs-noreply@linkedin.com>", subject: "5 new jobs for you" }))).toBeNull();
    expect(classifyEmail(mail({ subject: "Jobs you may be interested in", snippet: "Unfortunately this one closed." }))).toBeNull();
    expect(classifyEmail(mail({ subject: "Recommended jobs", snippet: "Thank you for your interest" }))).toBeNull();
  });

  test("negative: a newsletter mentioning next steps is not an interview", () => {
    const r = classifyEmail(mail({
      from_addr: "Morning Brew <hello@morningbrew.com>",
      subject: "Next steps for the economy",
      snippet: "Here are the next steps for markets this week.",
    }));
    expect(r).toBeNull();
  });

  test("negative: unrelated mail returns null", () => {
    expect(classifyEmail(mail({ subject: "Your package has shipped", snippet: "Arriving Tuesday." }))).toBeNull();
  });
});

describe("matchApp", () => {
  test("matches a sender display name and domain", () => {
    const apps = [app({ company: "Contoso Energy", role: "Co-op" }), app({ company: "Northwind Bank (Retail)", role: "Analyst" })];
    const m = mail({ from_addr: "Northwind Bank <no-reply@northwindbank.com>", subject: "Update on your application" });
    expect(matchApp(m, apps)?.company).toBe("Northwind Bank (Retail)");
  });

  test("matches a Greenhouse-style subdomain", () => {
    const m = mail({ from_addr: "no-reply@acme.greenhouse-mail.io", subject: "Thanks" });
    expect(matchApp(m, [app({ company: "Acme Corp" })])?.company).toBe("Acme Corp");
  });

  test("short generic domain does not match Contoso Energy (single token under 4 chars)", () => {
    const m = mail({ from_addr: "recruiting@ce.com", subject: "Your application" });
    expect(matchApp(m, [app({ company: "Contoso Energy", role: "Co-op" })])).toBeNull();
  });

  test("ignores skipped applications", () => {
    expect(matchApp(mail(), [app({ status: "skipped" })])).toBeNull();
  });

  test("normalizes suffixes and parentheticals", () => {
    const m = mail({ from_addr: "Team <team@acme.com>", subject: "Acme application received" });
    expect(matchApp(m, [app({ company: "The Acme Group, Inc. (Remote)" })])?.company).toBe("The Acme Group, Inc. (Remote)");
  });

  test("with several roles at one company, prefers the role named in the subject", () => {
    const data = app({ role: "Data Analyst Intern", last_update: "2026-11-20" });
    const swe = app({ role: "Software Engineer Intern", last_update: "2026-10-01" });
    const m = mail({ subject: "Next steps: Software Engineer Intern" });
    expect(matchApp(m, [data, swe])).toBe(swe);
  });

  test("without a role overlap, falls back to the most recent non-closed application", () => {
    const rejected = app({ role: "Product Intern", status: "rejected", last_update: "2026-11-30" });
    const open = app({ role: "Data Intern", status: "applied", last_update: "2026-10-01" });
    expect(matchApp(mail({ subject: "Thanks for applying" }), [rejected, open])).toBe(open);
  });
});

describe("suggestUpdates", () => {
  test("applied -> interview and drafted -> applied are suggested", () => {
    const out = suggestUpdates([mail({ id: "i", subject: "Invitation to interview" })], [app({ status: "applied" })]);
    expect(out.map((s) => [s.suggestedStatus, s.currentStatus])).toEqual([["interview", "applied"]]);
    const out2 = suggestUpdates([mail({ subject: "Thank you for applying" })], [app({ status: "drafted" })]);
    expect(out2[0]?.suggestedStatus).toBe("applied");
    expect(out2[0]?.company).toBe("Acme");
  });

  test("forward-only: applied email never moves an interview row back", () => {
    expect(suggestUpdates([mail({ subject: "Thank you for applying" })], [app({ status: "interview" })])).toEqual([]);
  });

  test("rejection is allowed from drafted/applied/interview only", () => {
    const rej = mail({ snippet: "Unfortunately, the position has been filled." });
    for (const status of ["drafted", "applied", "interview"]) {
      expect(suggestUpdates([rej], [app({ status })])).toHaveLength(1);
    }
    for (const status of ["offer", "hired", "rejected", "withdrawn", "held", "skipped"]) {
      expect(suggestUpdates([rej], [app({ status })])).toEqual([]);
    }
  });

  test("applied is only suggested from drafted or held", () => {
    const applied = mail({ subject: "Thank you for applying" });
    expect(suggestUpdates([applied], [app({ status: "held" })])[0]?.suggestedStatus).toBe("applied");
    expect(suggestUpdates([applied], [app({ status: "applied" })])).toEqual([]);
  });

  test("interview needs current rank below 2; offer needs rank below 3", () => {
    const invite = mail({ subject: "Invitation to interview" });
    const offer = mail({ subject: "Offer letter enclosed" });
    expect(suggestUpdates([invite], [app({ status: "interview" })])).toEqual([]);
    expect(suggestUpdates([offer], [app({ status: "interview" })])[0]?.suggestedStatus).toBe("offer");
    expect(suggestUpdates([offer], [app({ status: "offer" })])).toEqual([]);
    expect(suggestUpdates([offer], [app({ status: "hired" })])).toEqual([]);
  });

  test("one suggestion per tracker row: the newest qualifying email wins", () => {
    const older = mail({ id: "old", date: "2026-12-01T09:00:00Z", subject: "Thank you for applying" });
    const newer = mail({ id: "new", date: "2026-12-03T09:00:00Z", subject: "Invitation to interview" });
    const out = suggestUpdates([older, newer], [app({ status: "drafted" })]);
    expect(out).toHaveLength(1);
    expect(out[0]?.emailId).toBe("new");
    expect(out[0]?.suggestedStatus).toBe("interview");
  });

  test("a non-qualifying newer email does not block an older qualifying one", () => {
    const older = mail({ id: "old", date: "2026-12-01T09:00:00Z", subject: "Thank you for applying" });
    const newer = mail({ id: "new", date: "2026-12-03T09:00:00Z", subject: "Thank you for applying" });
    const out = suggestUpdates([older, newer], [app({ status: "drafted" })]);
    expect(out.map((s) => s.emailId)).toEqual(["new"]);
  });

  test("multiple rows: suggestions are returned newest first", () => {
    const apps = [app({ company: "Acme", status: "drafted" }), app({ company: "Beta Labs", role: "Analyst", status: "applied" })];
    const mails = [
      mail({ id: "a", date: "2026-12-01T00:00:00Z", subject: "Thank you for applying" }),
      mail({ id: "b", date: "2026-12-04T00:00:00Z", from_addr: "Beta Labs <jobs@betalabs.com>", subject: "Invitation to interview" }),
    ];
    const out = suggestUpdates(mails, apps);
    expect(out.map((s) => s.emailId)).toEqual(["b", "a"]);
    expect(out.map((s) => s.company)).toEqual(["Beta Labs", "Acme"]);
  });

  test("newsletters and unmatched senders produce nothing", () => {
    const apps = [app({ status: "applied" })];
    const newsletter = mail({ from_addr: "Acme Weekly <news@acme.com>", subject: "Next steps for the economy", snippet: "Next steps for markets." });
    const stranger = mail({ from_addr: "jobs@unrelated.org", subject: "Invitation to interview" });
    expect(suggestUpdates([newsletter, stranger], apps)).toEqual([]);
  });
});

test("rejection phrasings from real portals", () => {
  const mail = (snippet: string) => ({ id: "x", from_addr: "careers@northwindbank.com", subject: "Regarding your application to Northwind Bank", snippet, date: "2026-12-02" });
  expect(classifyEmail(mail("Thank you for your interest ... After careful consideration, we have decided not to move forward"))?.status).toBe("rejected");
  expect(classifyEmail(mail("we have decided to move forward with other candidates"))?.status).toBe("rejected");
  expect(classifyEmail(mail("Thank you for applying to the 2027 IT-Product & Strategy Summer Intern position."))?.status).toBe("applied");
});
