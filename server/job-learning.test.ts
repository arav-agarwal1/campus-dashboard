import { expect, test } from "bun:test";
import { MAX_NUDGE, preferenceNudge, roleFeatures, trainPreferences, type Signal } from "./job-learning";

const many = (n: number, title: string, positive: boolean): Signal[] => Array.from({ length: n }, (_, i) => ({ company: `Co${i}${title}`, title, weight: 1, positive }));

test("titles become words, phrases and focus areas without counting a phrase twice", () => {
  const f = roleFeatures({ title: "Forward Deployed Engineer Intern (Summer 2027)", company: "Acme" });
  expect(f).toContain("phrase:forward deployed");
  expect(f).not.toContain("word:forward");
  expect(f).not.toContain("word:intern");
});

test("roles like the ones the user applies to rise, roles like the ones they remove fall, within the cap", () => {
  const prefs = trainPreferences([...many(8, "Forward Deployed Engineer Intern", true), ...many(10, "Research Scientist Intern", false), ...many(6, "Data Analyst Intern", true), ...many(6, "Data Analyst Intern", false)]);
  const up = preferenceNudge(prefs, { title: "Forward Deployed AI Engineer", company: "Nova" });
  const down = preferenceNudge(prefs, { title: "Research Scientist, Vision", company: "Nova" });
  expect(up.delta).toBeGreaterThan(0);
  expect(down.delta).toBeLessThan(0);
  expect(Math.abs(down.delta)).toBeLessThanOrEqual(MAX_NUDGE);
  expect(up.reasons.join(" ")).toContain("forward deployed");
});

test("no nudge until there is enough history on both sides", () => {
  const prefs = trainPreferences(many(3, "Forward Deployed Engineer Intern", true));
  expect(preferenceNudge(prefs, { title: "Forward Deployed Engineer", company: "x" })).toEqual({ delta: 0, reasons: [] });
});
