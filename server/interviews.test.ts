import { describe, expect, test } from "bun:test";
import { looksLikeScheduledInterview, parseAiInterview, parseInterviewText } from "./interviews";

const ref = new Date("2026-11-01T12:00:00Z");

describe("interview parser", () => {
  test("long form with ET and Zoom link", () => {
    const p = parseInterviewText("Your interview is on Thursday, November 13, 2026 at 2:00 PM ET.\nJoin: https://acme.zoom.us/j/12345?pwd=abc", ref)!;
    expect(p.start).toBe("2026-11-13T14:00:00-05:00");
    expect(p.end).toBe("2026-11-13T14:30:00-05:00");
    expect(p.link).toBe("https://acme.zoom.us/j/12345?pwd=abc");
  });
  test("numeric date with EST", () => {
    const p = parseInterviewText("Interview: 11/13/2026 2:00pm EST", ref)!;
    expect(p.start).toBe("2026-11-13T14:00:00-05:00");
  });
  test("EDT in summer resolves to -04:00", () => {
    const p = parseInterviewText("Interview on June 9, 2026 at 10:15 AM EDT", ref)!;
    expect(p.start).toBe("2026-06-09T10:15:00-04:00");
  });
  test("calendar-style range with meridiem on the end only", () => {
    const p = parseInterviewText("Nov 13 · 2:00 – 2:45pm (EST)\nhttps://teams.microsoft.com/l/meetup-join/abc", ref)!;
    expect(p.start).toBe("2026-11-13T14:00:00-05:00");
    expect(p.end).toBe("2026-11-13T14:45:00-05:00");
    expect(p.link).toContain("teams.microsoft.com");
  });
  test("range crossing noon and Pacific zone", () => {
    const p = parseInterviewText("December 3, 2026, 11:00 - 12:00 PM PT", ref)!;
    expect(p.start).toBe("2026-12-03T11:00:00-08:00");
    expect(p.end).toBe("2026-12-03T12:00:00-08:00");
  });
  test("defaults to New York and rolls year forward", () => {
    const p = parseInterviewText("Join us Jan 5 at 9am", ref)!;
    expect(p.start).toBe("2027-01-05T09:00:00-05:00");
  });
  test("no time returns null", () => {
    expect(parseInterviewText("Please send your availability for next week", ref)).toBeNull();
  });
});

describe("candidate and AI parsing", () => {
  test("confirmed vs availability request", () => {
    expect(looksLikeScheduledInterview("Interview Confirmation - Acme", "")).toBe(true);
    expect(looksLikeScheduledInterview("Next steps", "Please share your availability for an interview")).toBe(false);
  });
  test("AI JSON is validated defensively", () => {
    expect(parseAiInterview('```json\n{"start":"2026-11-13T14:00:00-05:00","end":null,"link":"https://meet.google.com/abc","company":"Acme"}\n```')?.company).toBe("Acme");
    expect(parseAiInterview('{"start":"tomorrow"}')).toBeNull();
    expect(parseAiInterview("nope")).toBeNull();
  });
});
