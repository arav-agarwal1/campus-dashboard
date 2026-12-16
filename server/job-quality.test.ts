import { describe, expect, test } from "bun:test";
import { graduateOnly, lowPayReason, parseHourlyPay, postingPay } from "./job-quality";

describe("graduateOnly", () => {
  const blocked: [string, string][] = [
    ["Data Analytics Intern", "Requirements: • Completion of first year of Master’s or PhD program in Biostatistics/Data Science"],
    ["Research Intern, Frontier Agents", "1. Currently pursuing a Ph.D. degree in Computer Science, Electrical Engineering, or a related field."],
    ["Algorithm Engineering Intern", "Pursuing a Ph.D. in Computer Science, Computer Engineering, Electrical Engineering, Applied Math."],
    ["Quantum Information Research Intern", "Currently be enrolled in a program or a candidate for a doctoral degree in Quantum Information Science."],
    ["Signal Integrity Intern", "The role is designed for graduate students and recent graduates with strong engineering fundamentals."],
    ["AI Research Scientist Intern", "This Summer 2027 internship is designed for PhD and MS students, as well as equivalent researchers."],
    ["Systems Engineering Intern", "Currently pursuing a Masters or PhD in Engineering or Physics with experience in optics."],
    ["PhD Software Engineer Intern", "Build distributed systems."],
    ["Data Science Intern", "Must hold a bachelor's degree and be currently pursuing a master's degree in statistics."],
  ];
  for (const [title, text] of blocked) test(`blocks: ${text.slice(0, 50)}`, () => expect(graduateOnly(title, text)).not.toBeNull());

  const open: [string, string][] = [
    ["AI Engineering Intern", "The twelve-week program is offered to undergraduate and graduate students."],
    ["Electrical Engineer Intern", "Pursuing a degree in electrical engineering. Master’s or PhD degree or candidate is a plus."],
    ["Firmware Intern", "Working towards a Bachelor’s, Masters or PhD degree in electrical engineering or software engineering."],
    ["Data Collection Engineer Intern", "Currently pursuing a BS, MS, or PhD in Computer Science, Data Engineering, or a related field."],
    ["RL Engineer Intern", "This internship is an opportunity for Bachelor's and Master's students to join the Persona team."],
    ["Applied AI Engineer Intern", "Candidates with deeper research experience, including AI PhDs, may be a stronger fit for our research role."],
    ["Software Intern", "We work with graduate-level ideas. Currently enrolled in a degree program, graduating 2028 or 2029."],
    ["Quantum Hardware Intern", "Currently pursuing or recently completed a Bachelor's, Master's, or Ph.D. in physics."],
    ["Software Engineering Intern", "Hourly pay is $40.00 for undergraduate students and $45.00 for Master's students."],
    ["GIS Intern Co-op", "Open to students entering their junior or senior year or to students pursuing their MS degree."],
  ];
  for (const [title, text] of open) test(`keeps: ${text.slice(0, 50)}`, () => expect(graduateOnly(title, text)).toBeNull());
});

describe("pay", () => {
  test("hourly ranges", () => {
    expect(parseHourlyPay("The pay range for this role is $22.00 - $28.00 per hour.")).toMatchObject({ min: 22, max: 28 });
    expect(parseHourlyPay("Hourly rate: $45/hr")).toMatchObject({ min: 45, max: 45 });
  });
  test("monthly and yearly convert to hourly", () => {
    expect(parseHourlyPay("Compensation: $8,000 per month")!.max).toBeCloseTo(46.15, 1);
    expect(parseHourlyPay("The annual base salary range is $83,200 – $104,000.")).toMatchObject({ min: 40, max: 50 });
    expect(parseHourlyPay("Salary range $80k-$100k")!.min).toBeCloseTo(38.46, 1);
  });
  test("ignores funding, bonuses and other dollar amounts", () => {
    expect(parseHourlyPay("We raised $40 million in our Series B and have $2 billion in assets.")).toBeNull();
    expect(parseHourlyPay("Interns receive a $2,000 relocation stipend and housing.")).toBeNull();
  });
  test("pay field is read without a pay word", () => {
    expect(postingPay({ pay: "$20 - $24" })).toMatchObject({ min: 20, max: 24 });
    expect(postingPay({ pay: "Unpaid internship" })).toMatchObject({ unpaid: true });
    expect(postingPay({ pay: null, payDetails: { min: 6000, max: 7000, period: "monthly" } })!.max).toBeCloseTo(40.38, 1);
    expect(postingPay({ pay: null, description: "Pay: $30–$35 an hour depending on experience." })).toMatchObject({ min: 30, max: 35, source: "description" });
  });
  test("under $25/hr is cut unless the fit is strong", () => {
    const low = parseHourlyPay("Pay: $18-$22 per hour");
    expect(lowPayReason(low, 70)).toContain("under $25/hr");
    expect(lowPayReason(low, 88)).toBeNull();
    expect(lowPayReason(parseHourlyPay("Pay: $20-$30 per hour"), 50)).toBeNull();
    expect(lowPayReason(null, 40)).toBeNull();
  });
});
