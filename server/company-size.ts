import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./config";

/**
 * How big a company is, as far as work reaching real users goes.
 *  startup    under about 500 people, or early stage
 *  growth     pre-IPO, recently public, or roughly 500 to 10,000 people (Rivian, Zoox and similar)
 *  large      established, roughly 10,000 to 60,000 people
 *  enterprise household giants and the big banks, consultancies and defense primes
 * These are approximate, from general knowledge, and only meant to order and filter the feed. Add or correct
 * companies in data/company-size.json, for example { "Rivian": "growth" }.
 */
export type CompanyTier = "startup" | "growth" | "large" | "enterprise";
export const TIER_LABEL: Record<CompanyTier, string> = { startup: "Startup", growth: "Growth stage", large: "Large", enterprise: "Enterprise" };

const TIERS: Record<CompanyTier, string[]> = {
  startup: [
    "Abridge", "Acadian Asset Management", "Atoms", "Austin Sensing Company", "Bayesian Health", "ClearEdge", "ConductorAI", "CustomerInsights.AI",
    "DEEP", "DV Trading", "Diamond Foundry", "Emergent Holdings", "Emerson Collective", "EngRadar", "Etched", "FieldPulse", "Forward Networks",
    "Goaly", "Goaly AI", "Grid United", "Integration Innovation (i3)", "Lightmatter", "MarshBerry", "OpenSesame", "Parspec", "Persona AI", "Redapt",
    "Rescale", "Rivet Industries", "Robert Bosch Venture Capital", "RoboForce", "Scout AI", "Secretariat", "SemiAI", "Starfish Space",
    "State of Wisconsin Investment Board", "Sygaldry Technologies", "Teza Technologies", "USAFacts", "Washington Nationals", "delight.ai",
  ],
  growth: [
    "Addepar", "AeroVironment", "Ambiq", "Analytic Partners", "Anduril", "Anduril Industries", "Arch Capital Group", "Archer", "Arkansas Blue Cross",
    "Atlantic Health System", "BCM One", "Baird", "Bandwidth", "Blackhawk Network", "Bloom Energy", "Blue Cross Blue Shield of Massachusetts", "Brevan Howard", "Bose",
    "Bose Corporation", "Boston Dynamics", "Boston Public Health Commission", "C3 AI", "Cambridge Associates", "Cboe Global Markets", "Cerebras",
    "Clearwater Analytics", "Cloudflare", "CoStar Group", "Coinbase", "Conning", "Costa Farms", "Crane Co.", "Databricks", "Docusign", "Draper",
    "ENGIE North America", "EPRI", "Environmental Defense Fund", "Federal Reserve Bank of Atlanta", "Federal Reserve Bank of San Francisco",
    "Firefly Aerospace", "Formlabs", "GenScript", "GoFundMe", "Guardian", "Hadrian", "Hudson River Trading", "Iridium",
    "Johns Hopkins Applied Physics Laboratory", "Kentucky Farm Bureau", "Ketjen Corporation", "Langan Engineering & Environmental Services", "Lazard",
    "Lucid Motors", "Lyft", "Marvell", "Medpace", "Menasha", "Moloco", "MongoDB", "Moore Colson", "Murex", "Nasdaq", "National Life", "Noblis", "OCLC",
    "Optiver", "PPL Corporation", "PRGX Global", "Pinterest", "Podium", "Postman", "Proofpoint", "Q2", "QTS", "Qube Research & Technologies", "Ralliant",
    "Ramp", "Revelyst", "Riot Games", "Rivian", "Rivian and Volkswagen Group Technologies", "Robinhood", "S&T Bank", "SPLC", "Southern Poverty Law Center",
    "Sallie Mae", "Scale", "Shamrock Foods Company", "SharkNinja", "Shield AI", "Smartsheet", "Snap", "Sonatype", "Southwest Power Pool", "StepStone Group",
    "Stifel", "Stripe", "Susquehanna International Group", "Symbotic", "TGS", "Tactile Medical", "Tanium", "Teradyne", "TerraPower", "Texas Capital Bank",
    "The Aerospace Corporation", "The Haskell Company", "TikTok USDS Joint Venture", "Tinder", "Tower Research Capital", "Toyota Research Institute",
    "Tractian", "Trimont", "Two Sigma", "University Corporation for Atmospheric Research", "University of Phoenix", "Vertex Pharmaceuticals", "ViaSat",
    "Viavi Solutions", "Vibrantz Technologies", "Viking Forest Products", "Voya Investment Management", "Waters", "Waymo", "Wayve", "West Bend Insurance",
    "West Monroe", "Westinghouse Electric Company", "Williams International", "Xometry", "Zoox", "iCapital", "nLIGHT",
  ],
  large: [
    "AMETEK", "ASML", "Adobe", "Amgen", "Analog Devices", "Applied Materials", "AutoNation", "Atlassian", "Bain & Company", "Baxter International", "BlackRock",
    "Booz Allen", "Booz Allen Hamilton", "Boston Consulting Group (BCG)", "Bristol Myers Squibb", "Cantor Fitzgerald", "Coherent", "Cooper Standard",
    "Copart", "Corteva Agriscience", "Cox Automotive", "Crowe", "DoorDash", "Emerson", "Equifax", "Eversource Energy", "First Citizens BancShares",
    "Fox Corporation", "GM Financial", "Garmin", "General Dynamics Information Technology", "General Dynamics Mission Systems", "GlobalFoundries",
    "Goldman Sachs", "Greystar", "HDR", "Henkel", "ICE", "Intuit", "Intuitive", "Intuitive Surgical", "KLA", "KPMG Canada", "Keysight Technologies",
    "Leidos", "Life Time", "M&T Bank", "MOL Group", "Marmon Holdings", "Moog", "Motorola Solutions", "NAPA Auto Parts", "NCR Voyix", "NVIDIA", "Nabors Industries",
    "Natixis Corporate & Investment Banking", "Navy Federal Credit Union", "Netflix", "New York Life", "New York Life Insurance Co",
    "New York Life Investment Management", "Paccar", "Parsons", "Post Holdings", "Precision Castparts", "Qualcomm", "RWE", "RWE Renewables", "RaceTrac",
    "Renesas Electronics", "Reyes Coca-Cola", "S&P Global", "Saab", "Samsung Research America", "Samsung Research America (SRA)",
    "Siemens Digital Industries Software", "Signet Jewelers", "Skyworks", "Solventum", "Staples", "State Street", "Synopsys", "Synopsys Inc", "Tapestry",
    "Technip Energies", "Techtronic Industries - TTI", "Texas Instruments", "The Hartford", "The Toro Company", "Trimble", "US Foods", "Underwriters Laboratories",
    "Vanguard", "Vertiv", "Visa", "W.W. Grainger", "Zebra Technologies",
  ],
  enterprise: [
    "7-Eleven", "ABB", "AT&T", "AbbVie", "Amazon", "Amazon Web Services (AWS)", "American Express", "AstraZeneca", "BAE Systems", "Bank of America",
    "Bank of Montreal", "Bosch Home Comfort", "ByteDance", "CVS Health", "Capital One", "Caterpillar", "Cisco", "Citi", "Cox", "Dell Technologies",
    "Delta Air Lines", "Elevance Health", "Ericsson", "Ernst & Young", "GE Aerospace", "GE Vernova", "GEICO", "General Motors", "Google", "Honeywell",
    "Honeywell Aerospace", "Hyundai Motor Company", "IBM", "Intel", "JPMorganChase", "Jabil", "Johnson & Johnson MedTech", "Johnson Controls",
    "Jones Lang LaSalle", "Koch Industries", "Magna International", "McKesson", "Meta", "Microsoft", "Nissan Motor Corporation", "Nokia", "Northrop Grumman",
    "Oracle", "PNC Financial Services", "Philips", "PricewaterhouseCoopers (PwC)", "PwC", "RTX", "Raytheon", "Roche", "Royal Caribbean Group", "Salesforce",
    "Sanofi", "Schneider Electric", "Siemens", "State Farm", "T-Mobile", "TE Connectivity", "TikTok", "Takeda", "Tesla", "The Home Depot", "TotalEnergies",
    "UPS", "Universal Destinations & Experiences", "Universal Health Services", "Walmart", "Wells Fargo",
  ],
};

/** Lowercase letters and digits only, with corporate suffixes dropped, so "Anduril Industries, Inc." still matches. */
export function normalizeCompany(name: string): string {
  return name.toLowerCase().replace(/&/g, "and").replace(/\((?:[^)]*)\)/g, " ")
    .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company|the)\b\.?/g, " ").replace(/[^a-z0-9]+/g, "");
}

function buildIndex(extra: Record<string, unknown> = {}) {
  const index = new Map<string, CompanyTier>();
  for (const [tier, names] of Object.entries(TIERS) as [CompanyTier, string[]][]) for (const name of names) index.set(normalizeCompany(name), tier);
  for (const [name, tier] of Object.entries(extra)) if (typeof tier === "string" && tier in TIER_LABEL) index.set(normalizeCompany(name), tier as CompanyTier);
  return index;
}

let index: Map<string, CompanyTier> | null = null;
function load() {
  if (index) return index;
  let overrides: Record<string, unknown> = {};
  const file = join(ROOT, "data", "company-size.json");
  try { if (existsSync(file)) overrides = JSON.parse(readFileSync(file, "utf8")); } catch (error) { console.warn("[company-size] ignoring data/company-size.json:", (error as Error).message); }
  return (index = buildIndex(overrides));
}

export function companyTier(name: string | null | undefined): CompanyTier | null {
  if (!name) return null;
  const key = normalizeCompany(name);
  return key ? load().get(key) ?? null : null;
}

/**
 * Ordering nudge on the 0-100 fit score. The user wants small teams where their work ships: startups and
 * growth-stage companies float up, household giants sink a little. Unknown companies are left alone.
 */
export const SIZE_BONUS: Record<CompanyTier, number> = { startup: 10, growth: 12, large: 0, enterprise: -8 };
export const sizeBonus = (tier: CompanyTier | null | undefined) => (tier ? SIZE_BONUS[tier] : 0);

/** Test hook: rebuild the index with explicit overrides. */
export function resetCompanySize(overrides?: Record<string, unknown>) { index = overrides ? buildIndex(overrides) : null; }
