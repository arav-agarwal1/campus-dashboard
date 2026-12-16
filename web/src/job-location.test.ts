import { expect, test } from "bun:test";
import { MAJOR_CITIES, homePattern, matchesJobLocation } from "./job-location";

test("city filters include alternate posting locations and honor explicit states", () => {
  expect(MAJOR_CITIES).toHaveLength(10);
  expect(matchesJobLocation("san-diego", { location: "Phoenix, AZ", locations: ["Phoenix, AZ", "US-CA-San-Diego"] })).toBe(true);
  expect(matchesJobLocation("dallas", { location: "Dallas, GA" })).toBe(false);
  expect(matchesJobLocation("nyc", { location: "Brooklyn, NY" })).toBe(true);
  expect(matchesJobLocation("fort-worth", { location: "Fort-Worth, TX" })).toBe(true);
  expect(matchesJobLocation("chicago", { location: "Chicago Heights, IL" })).toBe(true);
  expect(matchesJobLocation("san-antonio", { location: "San Diego, CA" })).toBe(false);
});

test("home area, remote, and saved filters work with the same matcher", () => {
  const home = homePattern(["Springfield", "Chatham"]);
  expect(matchesJobLocation("home", { location: "Chatham, IL" }, "", home)).toBe(true);
  expect(matchesJobLocation("home", { location: "Peoria, IL" }, "", home)).toBe(false);
  expect(matchesJobLocation("home", { location: "Chatham, IL" }, "", null)).toBe(false);
  expect(matchesJobLocation("remote", { location: "United States", workplace: "Remote" })).toBe(true);
  expect(matchesJobLocation("saved", { location: "Seattle, WA" }, "Seattle")).toBe(true);
});
