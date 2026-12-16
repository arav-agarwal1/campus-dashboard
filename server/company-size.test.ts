import { expect, test } from "bun:test";
import { companyTier, normalizeCompany, resetCompanySize, sizeBonus } from "./company-size";
import { freshJobs, type RankedJob } from "./connectors/jobs";

test("matches company names regardless of suffixes, punctuation and parentheses", () => {
  resetCompanySize();
  expect(normalizeCompany("Anduril Industries, Inc.")).toBe("andurilindustries");
  expect(companyTier("Rivian")).toBe("growth");
  expect(companyTier("Zoox")).toBe("growth");
  expect(companyTier("The Home Depot")).toBe("enterprise");
  expect(companyTier("Amazon Web Services (AWS)")).toBe("enterprise");
  expect(companyTier("Etched")).toBe("startup");
  expect(companyTier("Some Unlisted Company")).toBeNull();
});

test("overrides from data/company-size.json win and bad entries are ignored", () => {
  resetCompanySize({ Rivian: "large", "New Startup": "startup", Nope: "huge" });
  expect(companyTier("Rivian")).toBe("large");
  expect(companyTier("New Startup")).toBe("startup");
  expect(companyTier("Nope")).toBeNull();
  resetCompanySize();
});

test("the feed ranks a smaller company above a giant with the same fit", () => {
  resetCompanySize();
  expect([sizeBonus("growth"), sizeBonus("enterprise"), sizeBonus(null)]).toEqual([12, -8, 0]);
  const today = new Date().toISOString().slice(0, 10);
  const job = (company: string, key: string) => ({ key, company, title: "AI Engineer Intern", url: `https://example.test/${key}`, first_seen: today, status: "ranked",
    portal: "test", rank_score: 70, rank_verdict: null, rank_date: today, posted: today, location: null, pay: null, description: null, rank_note: null,
    ai_engineering: false, rank_ineligible: false, grad_blocked: null }) as RankedJob;
  const order = freshJobs([job("Google", "g"), job("Rivian", "r"), job("Some Unlisted Company", "u")]).map((j) => j.company);
  expect(order).toEqual(["Rivian", "Some Unlisted Company", "Google"]);
});
