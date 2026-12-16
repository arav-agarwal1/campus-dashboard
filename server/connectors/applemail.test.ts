import { expect, test } from "bun:test";
import { keepOutlook } from "./applemail";
import { tagEmail } from "./google";

const keep = (from: string, subject: string) => keepOutlook(tagEmail(from, "", subject, "me@example.org"), from, subject);

test("Outlook keeps job and personal mail, drops store promos", () => {
  expect(keep("LinkedIn <jobs-noreply@linkedin.com>", "Your application was sent to Acme")).toBe(true);
  expect(keep("Acme Talent <talent@acme.com>", "Interview availability")).toBe(true);
  expect(keep("Sam Lee <sam.lee@icloud.com>", "Lunch Friday?")).toBe(true);
  expect(keep("Ekster <nest@ekster.com>", "Great Gifts. Even Better Deals.")).toBe(false);
  expect(keep("Condado Tacos <no_reply_at_condadotacos_com@example.net>", "HALF OFF TACOS TODAY")).toBe(false);
  expect(keep("OpenTable <OpenTable@em.opentable.com>", "The Best Weekends start with Brunch")).toBe(false);
});
