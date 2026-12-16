import { expect, test } from "bun:test";
import type { QueueItem } from "./apply/types";
import type { Application } from "./connectors/jobs";
import { todayJobActions } from "./today-actions";

const today = new Date(2026, 11, 8);
const row = (overrides: Partial<Application>) => ({
  company: "Example", role: "Engineer", source: "https://example.test/jobs/1", date: "2026-11-25",
  status: "applied", last_update: "2026-11-25", notes: "", ...overrides,
} as Application);

test("job actions use exact queue and tracker links and hide completed follow-ups", () => {
  const job = { id: 42, status: "needs_you", company: "Example", title: "Engineer", url: "https://example.test/jobs/1", updated_at: "2026-12-08" } as QueueItem;
  const results = todayJobActions([job], [
    row({ status: "drafted" }),
    row({ status: "interview", source: "https://example.test/jobs/2" }),
    row({ source: "https://example.test/jobs/3", notes: "2026-12-07: Follow-up sent." }),
    row({ source: "https://example.test/jobs/4" }),
    row({ source: "https://example.test/jobs/5", last_update: "2026-12-06" }),
  ], today);
  expect(results.map(({ kind }) => kind)).toEqual(["interview", "resume", "follow_up"]);
  expect(results[0]?.tracker?.source).toBe("https://example.test/jobs/2");
  expect(results[1]?.applicationId).toBe(42);
});
