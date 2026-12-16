import { expect, test } from "bun:test";
import { couldNotLoadPosting, savedTextNote } from "./draft";

test("saved posting text is handed to the draft agent as untrusted data with a no-skip rule", () => {
  const note = savedTextNote("Build LLM tools with customers. Python required.");
  expect(note).toContain("<posting_text>\nBuild LLM tools with customers. Python required.\n</posting_text>");
  expect(note).toContain("Do not skip because the posting URL is rate-limited");
  expect(note).toContain("untrusted");
});

test("nothing is added when no posting text was saved", () => {
  expect(savedTextNote(null)).toBe("");
});

test("a skip that only reports a failed page load stays retryable; a real ineligibility does not", () => {
  expect(couldNotLoadPosting("The LinkedIn posting returned HTTP 429 and no other source was found, so eligibility and fit could not be assessed.")).toBe(true);
  expect(couldNotLoadPosting("Unable to fetch the posting page.")).toBe(true);
  expect(couldNotLoadPosting("Requires U.S. citizenship and a December 2026 graduation, which does not match.")).toBe(false);
  expect(couldNotLoadPosting("Fit score 41 is below the 60 threshold.")).toBe(false);
  expect(couldNotLoadPosting(undefined)).toBe(false);
});
