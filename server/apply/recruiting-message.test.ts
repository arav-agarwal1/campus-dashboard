import { expect, test } from "bun:test";
import { matchRecruitingMessage } from "./status";

const base = { company: "Northwind Bank", status: "applied", last_update: "2026-12-06" };
const robot = { ...base, role: "Robotics Engineer", source: "https://example.test/1" };
const consulting = { ...base, role: "Technology Consultant", source: "https://example.test/2" };
const mail = { id: "msg", from_addr: "Recruiting <hiring@northwindbank.com>", subject: "Robotics Engineer interview", snippet: "", date: "2026-12-08" };

test("recruiting email links only to a unique requisition", () => {
  expect(matchRecruitingMessage(mail, [robot, consulting])).toBe(robot);
  expect(matchRecruitingMessage(mail, [robot, { ...robot, source: "https://example.test/3" }])).toBe(null);
  expect(matchRecruitingMessage({ ...mail, subject: "Recruiting follow-up" }, [robot, consulting])).toBe(null);
});
