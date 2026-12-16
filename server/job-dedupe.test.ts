import { expect, test } from "bun:test";
import { companiesMatch, dedupeListings, locationsOverlap, mergeLocations, roleMatcher, titleKey } from "./job-dedupe";
import { postingIdentity } from "./apply/apply-url";

const base = { company: "Meta", title: "Research Scientist Intern", url: "https://www.metacareers.com/jobs/1", location: "Redmond, WA", locations: ["Redmond, WA"] };

test("the same application link from several rows becomes one listing with every location", () => {
  const out = dedupeListings([
    { ...base, key: "a" },
    { ...base, key: "b", location: "Menlo Park, CA", locations: ["Menlo Park, CA"], url: "https://metacareers.com/jobs/1?utm_source=x" },
    { ...base, key: "c", location: "Redmond, WA +1", locations: ["Redmond, WA +1", "Seattle, WA"] },
  ]);
  expect(out).toHaveLength(1);
  expect(out[0]!.key).toBe("a");
  expect(out[0]!.locations).toEqual(["Redmond, WA", "Menlo Park, CA", "Seattle, WA"]);
  expect(out[0]!.location).toBe("Redmond, WA · Menlo Park, CA · Seattle, WA");
});

test("different application links stay separate even with the same company and title", () => {
  const out = dedupeListings([{ ...base }, { ...base, url: "https://www.metacareers.com/jobs/2", location: "Menlo Park, CA", locations: ["Menlo Park, CA"] }]);
  expect(out).toHaveLength(2);
});

test("a Jobright listing folds into the employer's listing only when company, title and a location match", () => {
  const employer = { company: "Shield AI", title: "Summer 2027 - Software Engineer Intern", url: "https://job-boards.greenhouse.io/shieldai/jobs/9", location: "San Diego, CA", locations: ["San Diego, CA"] };
  const jobright = { company: "Shield", title: "Software Engineer Intern (Summer 2027)", url: "https://jobright.ai/jobs/info/abc", location: "San Diego, CA, United States", locations: ["San Diego, CA, United States", "Dallas, TX"] };
  const out = dedupeListings([jobright, employer]);
  expect(out).toHaveLength(1);
  expect(out[0]!.url).toBe(employer.url); // the employer's link wins
  expect(out[0]!.locations).toEqual(["San Diego, CA", "Dallas, TX"]); // "San Diego, CA, United States" is the same place
  // Different city: could be a different requisition, so both stay.
  expect(dedupeListings([{ ...jobright, locations: ["Boston, MA"], location: "Boston, MA" }, employer])).toHaveLength(2);
  // Different role at the same company stays too.
  expect(dedupeListings([{ ...jobright, title: "Hardware Intern 2027" }, employer])).toHaveLength(2);
});

test("company and title matching is whole-word and ignores season, year and trailing city", () => {
  expect(companiesMatch("Shield", "Shield AI")).toBe(true);
  expect(companiesMatch("Meta", "Metabase")).toBe(false);
  expect(companiesMatch("Acme, Inc.", "Acme")).toBe(true);
  expect(titleKey("Software Engineer Intern (2027) - Austin, TX")).toBe(titleKey("Software Engineer Internship"));
  expect(titleKey("Data Intern")).not.toBe(titleKey("Data Science Intern"));
});

test("the same place written two ways counts once", () => {
  expect(mergeLocations(["Seattle, WA"], ["Seattle, WA, United States", "Bellevue, WA"])).toEqual(["Seattle, WA", "Bellevue, WA"]);
  expect(locationsOverlap(["Saint Louis, MO"], ["St. Louis, MO, United States"])).toBe(true);
  expect(locationsOverlap(["Atlanta, GA"], ["Bellevue, WA"])).toBe(false);
  expect(locationsOverlap([], ["Atlanta, GA"])).toBe(false);
});

test("state names, country suffixes and multi-place strings collapse to one entry per place", () => {
  expect(mergeLocations("Menlo Park, California, United States; Seattle, Washington, United States", ["Seattle, WA", "Menlo Park, CA"])).toEqual(["Menlo Park, California, United States", "Seattle, Washington, United States"]);
  expect(mergeLocations(["Sunnyvale, California USA"], ["Sunnyvale, CA"])).toEqual(["Sunnyvale, California"]);
  expect(mergeLocations(["Vancouver, Canada"], ["Vancouver, BC, Canada"])).toEqual(["Vancouver, Canada"]);
  expect(mergeLocations(["Portland, OR"], ["Portland, ME"])).toEqual(["Portland, OR", "Portland, ME"]); // same city name, different state
});

test("board copies of one role merge across locations, and the Workday requisition folds in with the employer link", () => {
  const li = (id: string, company: string, place: string) => ({ company, title: "Machine Learning Engineer - Summer Intern 2027", url: `https://www.linkedin.com/jobs/view/${id}`, location: place, locations: [place] });
  const workday = { company: "S&P Global", title: "Machine Learning Engineer - Summer Intern 2027", location: "Cambridge, MA · New York, NY", locations: ["Cambridge, MA", "New York, NY"],
    url: "https://spgi.wd5.myworkdayjobs.com/en-US/spgi_careers/job/Cambridge-MA/Machine-Learning-Engineer---Summer-Intern-2027_331714-1" };
  const kensho = { ...workday, company: "Kensho", url: "https://spgi.wd5.myworkdayjobs.com/en-US/kensho_careers/job/Cambridge-MA/Machine-Learning-Engineer---Summer-Intern-2027_331714" };
  const out = dedupeListings([li("1", "Kensho Technologies", "Cambridge, MA"), li("2", "Kensho Technologies", "New York, NY"), li("3", "S&P Global", "New York, NY"), li("4", "S&P Global", "Cambridge, MA"), kensho, workday]);
  expect(out).toHaveLength(1);
  expect(out[0]!.url).toContain("myworkdayjobs.com");
  expect(out[0]!.locations).toEqual(["Cambridge, MA", "New York, NY"]);
});

test("employer links with different requisitions in different places stay separate", () => {
  const job = { company: "Acme", title: "Data Intern", url: "https://job-boards.greenhouse.io/acme/jobs/1", location: "Austin, TX", locations: ["Austin, TX"] };
  expect(dedupeListings([job, { ...job, url: "https://job-boards.greenhouse.io/acme/jobs/2", location: "Denver, CO", locations: ["Denver, CO"] }])).toHaveLength(2);
});

test("a Workday requisition is one job under any board, locale or repost suffix", () => {
  const ids = [
    "https://marvell.wd1.myworkdayjobs.com/MarvellCareers2/job/Santa-Clara-CA/Legal-Operations-Intern--BS-BA---Summer-2027_2605582",
    "https://marvell.wd1.myworkdayjobs.com/MarvellCareers/job/Santa-Clara-CA/Legal-Operations-Intern--BS-BA---Summer-2027_2605582-1",
    "https://marvell.wd1.myworkdayjobs.com/en-US/marvellcareers/job/Santa-Clara-CA/Legal-Operations-Intern--BS-BA---Summer-2027_2605582-1/apply",
  ].map(postingIdentity);
  expect(new Set(ids).size).toBe(1);
  expect(postingIdentity("https://marvell.wd1.myworkdayjobs.com/MarvellCareers/job/Santa-Clara-CA/Other-Role_2605583")).not.toBe(ids[0]!);
});

test("a role already applied to matches under another link, title decoration or board copy", () => {
  const applied = roleMatcher([{ company: "Marvell", title: "Legal AI Enablement Intern", url: "https://marvell.wd1.myworkdayjobs.com/MarvellCareers/job/Santa-Clara-CA/Legal-Operations-Intern--BS-BA---Summer-2027_2605582-1" }]);
  expect(applied({ company: "Marvell", title: "Legal AI Enablement Intern - BS/BA - Summer 2027", url: "https://www.linkedin.com/jobs/view/99" })).toBe(true);
  expect(applied({ company: "Marvell Technology", title: "Other Role", url: "https://marvell.wd1.myworkdayjobs.com/en-US/marvellcareers2/job/X/Y_2605582" })).toBe(true);
  expect(applied({ company: "Marvell", title: "Hardware Intern", url: "https://www.linkedin.com/jobs/view/100" })).toBe(false);
  expect(applied({ company: "Meta", title: "Legal AI Enablement Intern", url: "https://www.linkedin.com/jobs/view/101" })).toBe(false);
});

test("the merged listing keeps the best score either copy earned", () => {
  const board = { company: "Kensho", title: "ML Intern", url: "https://www.linkedin.com/jobs/view/1", location: "New York, NY", locations: ["New York, NY"], rank_score: 86, rank_verdict: "strong fit" };
  const employer = { company: "Kensho", title: "ML Intern", url: "https://spgi.wd5.myworkdayjobs.com/en-US/kensho_careers/job/Cambridge-MA/ML-Intern_5", location: "Cambridge, MA · New York, NY", locations: ["Cambridge, MA", "New York, NY"], rank_score: 79, rank_verdict: "good fit" };
  const [one] = dedupeListings([board, employer]);
  expect(one!.url).toBe(employer.url);
  expect(one).toMatchObject({ rank_score: 86, rank_verdict: "strong fit" });
});

test("employer reposts of one role in exactly the same places merge; per-location requisitions do not", () => {
  const bose = (id: string) => ({ company: "Bose", title: "Audio ML Research Intern - Summer 2027", url: `https://bose.wd503.myworkdayjobs.com/Bose_Careers/job/US-MA---Framingham/Audio_R${id}`, location: "Framingham, MA", locations: ["Framingham, MA"] });
  expect(dedupeListings([bose("29455"), bose("29446")])).toHaveLength(1);
  const tiktok = (id: string, place: string) => ({ company: "TikTok", title: "ML Intern", url: `https://lifeattiktok.com/search/${id}`, location: place, locations: [place] });
  expect(dedupeListings([tiktok("1", "Seattle, WA"), tiktok("2", "San Jose, CA")])).toHaveLength(2);
  expect(mergeLocations(["Mt Laurel, NJ"], ["Mount Laurel, New Jersey (also Arlington, VA)"])).toEqual(["Mt Laurel, NJ", "Arlington, VA"]);
});

test("title wording does not hide a duplicate: Engineer vs Engineering, punctuation, season prefixes and word order", () => {
  expect(titleKey("Software Engineer Intern - Connected Systems")).toBe(titleKey("Software Engineering Intern, Connected Systems"));
  expect(titleKey("Summer 2027 Internship - Software Engineer")).toBe(titleKey("Software Engineering Intern"));
  expect(titleKey("Intern - Data Science - SMAI")).toBe(titleKey("Data Science Intern, SMAI"));
  expect(titleKey("Artificial Intelligence (AI) Engineering Intern")).toBe(titleKey("AI Engineer Intern"));
  expect(titleKey("Data Analytics Intern")).toBe(titleKey("Data Analyst Intern"));
  // Different roles stay different.
  expect(titleKey("Summer Associate Internship (Associate Data Engineer)")).not.toBe(titleKey("Summer Associate Internship (Product Security Engineer)"));
  expect(titleKey("Software Engineer Intern Co-op")).not.toBe(titleKey("Software Engineer Intern"));
  expect(titleKey("Data Engineer Intern")).not.toBe(titleKey("Data Scientist Intern"));
});

test("an employer role posted twice under different requisitions in the same places is one listing, with each place named once", () => {
  const places = ["Palo Alto, California", "Irvine, California"];
  const out = dedupeListings([
    { company: "Rivian and Volkswagen Group Technologies", title: "Software Engineer Intern - Connected Systems", url: "https://jobs.ashbyhq.com/rivianvw.tech/220a/application", location: places.join(" · "), locations: places },
    { company: "Rivian and Volkswagen Group Technologies", title: "Software Engineering Intern, Connected Systems", url: "https://jobs.ashbyhq.com/rivianvw.tech/62e4/application", location: "Palo Alto, CA · Irvine, CA", locations: ["Palo Alto, CA", "Irvine, CA"] },
  ]);
  expect(out).toHaveLength(1);
  expect(out[0]!.location).toBe("Palo Alto, California · Irvine, California");
  // A single row listing one place under two spellings is cleaned too.
  const single = dedupeListings([{ ...base, location: "Palo Alto, California · Palo Alto, CA", locations: ["Palo Alto, CA"] }]);
  expect(single[0]!.location).toBe("Palo Alto, CA");
});

test("the same iCIMS requisition on the employer's site and on iCIMS is one listing", () => {
  const out = dedupeListings([
    { company: "Noblis", title: "Data Science and Innovation Intern", url: "https://careers.noblis.org/jobs/28097?icims=1&lang=en-us", location: "Springfield, VA", locations: ["Springfield, VA"] },
    { company: "Noblis Inc", title: "Summer 2027 - Data Science and Innovation Intern", url: "https://jobs-noblis.icims.com/jobs/28097/job", location: "Reston, VA", locations: ["Reston, VA"] },
    { company: "Noblis", title: "Another Intern", url: "https://careers.noblis.org/jobs/28098?icims=1", location: "Reston, VA", locations: ["Reston, VA"] },
  ]);
  expect(out).toHaveLength(2);
  expect(out.find((job) => /Innovation/.test(job.title))!.locations).toEqual(["Springfield, VA", "Reston, VA"]);
});

test("a role removed in one place is screened out there, under any link or board, but not in another city", () => {
  const removed = roleMatcher([{ url: "https://jobs.ashbyhq.com/shield/aaa", company: "Shield AI", title: "Software Engineering Intern", places: ["Dallas, TX"] }]);
  const copy = { company: "Shield", title: "Summer 2027 - Software Engineer Intern", url: "https://www.linkedin.com/jobs/view/123" };
  expect(removed({ ...copy, location: "Dallas, TX, US" })).toBe(true);
  expect(removed({ ...copy, location: "Seattle, WA" })).toBe(false);
  expect(removed({ ...copy })).toBe(true); // no place on the posting: the role alone decides
  expect(removed({ ...copy, title: "Data Scientist Intern", location: "Dallas, TX" })).toBe(false);
  // An applied role has no place limit.
  expect(roleMatcher([{ company: "Shield AI", title: "Software Engineering Intern" }])({ ...copy, location: "Seattle, WA" })).toBe(true);
});

test("a posting number in the title does not make it a different role: the applied role screens out the JobID copy", () => {
  expect(titleKey("AI Software Engineer Intern - JobID-0364")).toBe(titleKey("AI Software Engineer Intern"));
  expect(titleKey("IT Security Engineer Intern (Req R-102881)")).toBe(titleKey("IT Security Engineer Intern"));
  expect(titleKey("AI Engineering Intern-41029")).toBe(titleKey("AI Engineer Intern"));
  expect(titleKey("Software Engineer Intern #4411")).toBe(titleKey("Software Engineer Intern"));
  // A different role at the same company is not screened.
  const applied = roleMatcher([{ company: "Innovative Defense Technologies", title: "AI Software Engineer Intern" }]);
  const posting = (title: string) => ({ company: "Innovative Defense Technologies", title, url: "https://idtus.pinpointhq.com/en/postings/x" });
  expect(applied(posting("AI Software Engineer Intern - JobID-0364"))).toBe(true);
  expect(applied(posting("Tactical Software Engineer Intern - JobID-0363"))).toBe(false);
  expect(applied(posting("IT Security Engineer Intern - JobID-0297"))).toBe(false);
  // Two copies of one role that differ only by posting number are one listing.
  const out = dedupeListings([
    { company: "Innovative Defense Technologies", title: "Tactical Software Engineer Intern", url: "https://idtus.pinpointhq.com/en/postings/aaa", location: "Arlington, VA", locations: ["Arlington, VA"] },
    { company: "Innovative Defense Technologies", title: "Tactical Software Engineer Intern - JobID-0363", url: "https://idtus.pinpointhq.com/en/postings/bbb", location: "Arlington, VA", locations: ["Arlington, VA"] },
  ]);
  expect(out).toHaveLength(1);
});
