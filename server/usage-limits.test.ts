import { describe, expect, test } from "bun:test";
import { parseClaudeLimits, parseCodexLimits } from "./usage-limits";

describe("account usage limit parsers", () => {
  test("reads Claude session and weekly windows", () => {
    const parsed = parseClaudeLimits(`Current session\n95% used\nResets 7:10pm (America/New_York)\nCurrent week (all models)\n51% used\nResets Dec 8 at 3pm (America/New_York)`);
    expect(parsed.fiveHour).toMatchObject({ usedPercent: 95, remainingPercent: 5, durationMins: 300 });
    expect(parsed.weekly).toMatchObject({ usedPercent: 51, remainingPercent: 49, durationMins: 10080 });
  });

  test("reads Codex five-hour and weekly windows", () => {
    const raw = JSON.stringify({ id: 2, result: { rateLimitsByLimitId: { codex: {
      primary: { usedPercent: 74, windowDurationMins: 300, resetsAt: 1796701463 },
      secondary: { usedPercent: 37, windowDurationMins: 10080, resetsAt: 1796920722 },
    } } } });
    const parsed = parseCodexLimits(raw);
    expect(parsed.fiveHour).toMatchObject({ usedPercent: 74, remainingPercent: 26, resetsAt: 1796701463 });
    expect(parsed.weekly).toMatchObject({ usedPercent: 37, remainingPercent: 63, resetsAt: 1796920722 });
  });
});
