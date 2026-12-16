/**
 * Hard facts read from a posting's own text: whether it is only open to graduate students, and what it pays per hour.
 * Both run on saved text with no network or AI, so they apply to every posting however it was ranked.
 */

// ---------- degree level ----------

/** Bump when the degree rules change so already-ranked postings are checked again. */
export const DEGREE_RULES_VERSION = 3;

const GRAD_DEGREE = String.raw`(?:master(?:'|’)?s?|m\.?s\.?(?![a-z])|m\.?eng|mba|ph\.?\s?d\.?|doctoral|doctorate|graduate)`;
/** Sentences that make graduate enrollment the requirement. */
const GRAD_REQUIRED = [
  new RegExp(String.raw`\b(?:pursuing|enrolled in|enrolment in|enrollment in|candidates? for|working (?:towards?|on)|completing|currently in|student in|students in|admitted to|registered in)\b[^.;\n]{0,40}?\b${GRAD_DEGREE}`, "i"),
  new RegExp(String.raw`\b(?:${GRAD_DEGREE})(?:\s*(?:,|and|or|\/|&)\s*${GRAD_DEGREE})*\s+(?:level\s+)?(?:students?|candidates?|interns?|program(?:me)?s?)\b`, "i"),
  new RegExp(String.raw`\b(?:first|second|1st|2nd|final) year of (?:an?\s+|the\s+|your\s+)?${GRAD_DEGREE}`, "i"),
  /\b(?:designed|intended|open|reserved) (?:only )?for (?:current )?(?:graduate|ph\.?\s?d\.?|doctoral|master(?:'|’)?s|ms) (?:students?|candidates?)\b/i,
];
/** Wording that makes a degree a bonus, not a requirement. */
const OPTIONAL = /\b(?:plus|preferred|preference|nice[- ]to[- ]have|bonus|ideal(?:ly)?|desired|desirable|a strength|advantage|stronger fit|welcome)\b/i;
/** An undergraduate degree named as something a current student can be pursuing. */
const UNDERGRAD = /\b(?:bachelor(?:'|’)?s?|b\.?s\.?(?![a-z])|b\.?a\.?(?![a-z])|b\.?sc|b\.?eng|undergrad(?:uate)?s?|sophomores?|freshm[ae]n|rising (?:junior|senior)s?|(?:college|university) (?:juniors?|seniors?)|junior (?:or|and|\/) senior|(?:freshman|sophomore|junior|senior) year|associate(?:'|’)?s degree|all (?:degree|academic) levels|any (?:degree|academic) level)\b/i;
/** "Must hold a bachelor's" describes a finished degree, so it does not open the role to undergraduates. */
const COMPLETED = /\b(?:hold(?:s|ing)?|completed|have (?:a|an|earned|completed)|has (?:a|an)|earned|obtained|already have|possess(?:es)?|graduated with)\b[^.;\n]{0,25}$/i;
const GRAD_TITLE = /\bph\.?\s?d\b|\bdoctoral\b|\bdoctorate\b|\bmba\b|\bmaster(?:'|’)?s\b|\bgraduate (?:student|intern|research)/i;

const sentences = (text: string) => text.replace(/\s+/g, " ").split(/(?<=[.;!?•])\s+|\s+[-•*·]\s+|\n/).map((s) => s.trim()).filter(Boolean);

function undergradEligible(text: string) {
  for (const sentence of sentences(text)) {
    const m = UNDERGRAD.exec(sentence);
    const before = sentence.slice(0, m?.index ?? 0);
    if (m && (!COMPLETED.test(before) || /\bpursuing\b|\benrolled\b/i.test(before))) return true;
  }
  return false;
}

/**
 * Why the posting is closed to an undergraduate, quoting the posting, or null. A role is graduate-only when a required
 * (not "preferred") sentence asks for graduate enrollment and nothing in the posting opens it to undergraduates.
 */
export function graduateOnly(title: string, text: string | null | undefined): string | null {
  const body = text ?? "";
  if (undergradEligible(body)) return null;
  if (GRAD_TITLE.test(title)) return `Title names a graduate program: ${title.match(GRAD_TITLE)![0]}`;
  for (const sentence of sentences(body)) {
    if (OPTIONAL.test(sentence) || /\$\s?\d/.test(sentence)) continue; // a preference, or a pay line ("$45 for master's students")
    for (const re of GRAD_REQUIRED) {
      const m = re.exec(sentence);
      if (m) return `Posting requires graduate enrollment: "${sentence.slice(Math.max(0, m.index - 20), m.index + m[0].length + 40).trim()}"`;
    }
  }
  return null;
}

// ---------- pay ----------

export type HourlyPay = { min: number; max: number; unpaid: boolean; text: string; source: "pay" | "details" | "description" };

/** Hours behind each pay period: 40-hour weeks, 2,080-hour years. */
const PER_HOUR: Record<string, number> = { hour: 1, day: 8, week: 40, month: 2080 / 12, year: 2080 };
const MONEY = String.raw`(?:US\s?)?\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k|K)?`;
const RANGE = new RegExp(String.raw`${MONEY}(?:\s?(?:USD|usd))?(?:\s*(?:-|–|—|to)\s*(?:US\s?)?\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k|K)?)?`, "g");
const PAY_CONTEXT = /\b(?:pay|salary|salaries|compensation|wage|hourly|rate|stipend|range|base|earn|per hour|annual|annually|USD|\/\s?h(?:ou)?r)\b|\$\s?\d+(?:\.\d+)?\s?(?:\/|per)\s?h/i;
const NOT_PAY = /\b(?:raised|funding|series [a-e]|valuation|revenue|billion|million|bn\b|mm\b|401\s?\(?k|relocation|sign[- ]on|signing|housing|travel|reimburs|equipment|tuition|bonus|donat|fee|cost|price|budget|assets|aum|arr\b)/i;
const UNPAID = /\bunpaid\b|\bvolunteer (?:position|role|internship|opportunity)\b|\bfor (?:academic )?credit only\b|\bno (?:monetary )?compensation\b|\bnot a paid\b|\bthis is not a paid\b/i;

function periodOf(after: string, before: string): string | null {
  const t = `${after.slice(0, 40)}`;
  if (/^\s*(?:USD\s*)?(?:\/|per|an|a|each)\s*(?:hour|hr|h)\b|^\s*(?:USD\s*)?hourly|^\s*\/\s*h\b/i.test(t) || /\bhourly\b/i.test(before.slice(-40))) return "hour";
  if (/^\s*(?:USD\s*)?(?:\/|per|a)\s*(?:month|mo)\b|^\s*(?:USD\s*)?monthly/i.test(t) || /\bmonthly\b/i.test(before.slice(-40))) return "month";
  if (/^\s*(?:USD\s*)?(?:\/|per|a)\s*(?:week|wk)\b|^\s*(?:USD\s*)?weekly/i.test(t) || /\bweekly\b/i.test(before.slice(-40))) return "week";
  if (/^\s*(?:USD\s*)?(?:\/|per|a)\s*day\b|^\s*(?:USD\s*)?daily/i.test(t)) return "day";
  if (/^\s*(?:USD\s*)?(?:\/|per|a|an)\s*(?:year|yr|annum)\b|^\s*(?:USD\s*)?(?:annual(?:ly)?|yearly)/i.test(t) || /\b(?:annual|annually|yearly|salary)\b/i.test(before.slice(-40))) return "year";
  return null;
}

const amount = (n: string, k?: string) => Number(n.replace(/,/g, "")) * (k ? 1000 : 1);

/** Turn an amount with no stated period into an hourly rate by its size (an intern's $30 is hourly, $8,000 monthly, $90,000 yearly). */
function inferPeriod(value: number): string | null {
  if (value >= 8 && value <= 250) return "hour";
  if (value >= 1500 && value <= 20_000) return "month";
  if (value >= 25_000 && value <= 400_000) return "year";
  return null;
}

/** The first pay range in the text, in dollars per hour. Only amounts in a pay sentence count, never funding or bonuses. */
export function parseHourlyPay(text: string | null | undefined, source: HourlyPay["source"] = "description", trustContext = false): HourlyPay | null {
  const t = (text ?? "").replace(/\s+/g, " ");
  if (!t) return null;
  for (const m of t.matchAll(RANGE)) {
    const before = t.slice(Math.max(0, m.index! - 90), m.index!);
    const after = t.slice(m.index! + m[0].length);
    if (!trustContext && !PAY_CONTEXT.test(`${before} ${m[0]} ${after.slice(0, 30)}`)) continue;
    if (NOT_PAY.test(`${before.slice(-50)} ${after.slice(0, 25)}`)) continue;
    const low = amount(m[1]!, m[2] ?? m[4]);
    const high = m[3] ? amount(m[3], m[4] ?? m[2]) : low;
    if (!(low > 0) || high < low) continue;
    const period = periodOf(after, before) ?? inferPeriod(high);
    if (!period) continue;
    const min = low / PER_HOUR[period]!, max = high / PER_HOUR[period]!;
    if (max < 5 || min > 500) continue; // not a plausible US wage: a misread number
    return { min: Math.round(min * 100) / 100, max: Math.round(max * 100) / 100, unpaid: false, text: m[0].trim(), source };
  }
  return null;
}

/** Pay for a posting: its pay field first, then structured details, then the posting text. */
export function postingPay(job: { pay?: string | null; payDetails?: { min?: number; max?: number; period?: string | null } | null; description?: string | null }): HourlyPay | null {
  const fromField = parseHourlyPay(job.pay, "pay", true);
  if (fromField) return fromField;
  const d = job.payDetails;
  if (d && (typeof d.min === "number" || typeof d.max === "number")) {
    const low = d.min ?? d.max!, high = d.max ?? d.min!;
    const period = (d.period ?? "").toLowerCase().replace(/ly$/, "").replace(/^annual$/, "year").replace(/^hr$/, "hour") || inferPeriod(high);
    const per = period && PER_HOUR[period];
    if (per) return { min: Math.round(low / per * 100) / 100, max: Math.round(high / per * 100) / 100, unpaid: false, text: `${low}–${high} per ${period}`, source: "details" };
  }
  if (UNPAID.test(job.pay ?? "") || UNPAID.test(job.description ?? "")) return { min: 0, max: 0, unpaid: true, text: "Unpaid", source: UNPAID.test(job.pay ?? "") ? "pay" : "description" };
  return parseHourlyPay(job.description, "description");
}

/** Pay floor in dollars per hour. Below it a posting is hidden unless its fit score is at least STRONG_FIT. */
export const MIN_HOURLY = 25;
export const STRONG_FIT = 85;

export const formatHourly = (p: HourlyPay) => p.unpaid ? "Unpaid" :
  p.min === p.max ? `$${p.max.toFixed(p.max % 1 ? 2 : 0)}/hr` : `$${p.min.toFixed(p.min % 1 ? 2 : 0)}–${p.max.toFixed(p.max % 1 ? 2 : 0)}/hr`;

/** Why a posting's pay hides it, or null. A strong fit stays listed whatever it pays (except unpaid). */
export function lowPayReason(pay: HourlyPay | null, score: number | null): string | null {
  if (!pay) return null;
  if (pay.unpaid) return (score ?? 0) >= 92 ? null : "Unpaid";
  if (pay.max >= MIN_HOURLY || (score ?? 0) >= STRONG_FIT) return null;
  return `Pays ${formatHourly(pay)}, under $${MIN_HOURLY}/hr`;
}
