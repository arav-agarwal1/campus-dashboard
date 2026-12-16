import { expect, test } from "bun:test";
import { guessLocation, guessPay } from "./tracker-meta";

test("location from role title and notes", () => {
  expect(guessLocation("Management Consulting Intern (Summer 2027, Denver)", "")).toBe("Denver");
  expect(guessLocation("AI Automation Co-Op", "applied 2026-07-23; Naperville, IL (Chicago area). Co-op")).toBe("Naperville, IL");
  expect(guessLocation("Summer 2027 Student Intern, AI (New Orleans, hybrid)", "")).toBe("New Orleans · Hybrid");
  expect(guessLocation("Software Engineer Intern", "fully remote role")).toBe("Remote");
  expect(guessLocation("Software Engineer Intern", "no details")).toBeNull();
});

test("pay from notes", () => {
  expect(guessPay("Pay $25-$30/hr per posting")).toBe("$25-$30/hr");
  expect(guessPay("listed at $45 per hour")).toBe("$45 per hour");
  expect(guessPay("no pay listed")).toBeNull();
});
