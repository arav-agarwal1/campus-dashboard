/**
 * Suggests application-status changes from job-related emails.
 *
 * Pipeline: classifyEmail (regex rules on sender + subject + snippet) -> matchApp (which tracked
 * application the email is about) -> suggestUpdates (forward-only moves, one per tracker row).
 * Conservative by design: a mail that fits no rule, or matches no application, produces nothing.
 */

export type MailLite = { id: string; from_addr: string; subject: string; snippet: string; date: string; category?: string | null };
export type AppLite = { company: string; role: string; status: string; source: string; last_update: string };
export type Suggestion = {
  emailId: string;
  company: string;
  role: string;
  /** The tracker row's posting link, so only that row moves (a company can have the same title twice). */
  source: string;
  /** Mail from spam or trash: shown for review, never applied automatically, since anyone can send it. */
  unverified: boolean;
  from: string;
  subject: string;
  date: string;
  currentStatus: string;
  suggestedStatus: "applied" | "interview" | "offer" | "rejected";
  reason: string;
};

type SuggestedStatus = Suggestion["suggestedStatus"];

/** Newsletters and job-board digests. Checked before any status rule so their wording can't trigger one. */
const MARKETING = /job alerts?|jobs you may be interested in|recommended jobs|new jobs/i;

/** Ordered: the first rule that matches wins. */
const RULES: { status: SuggestedStatus; re: RegExp }[] = [
  {
    status: "rejected",
    re: /unfortunately|not (be )?moving forward|(decided|chosen|elected) not to (move|proceed|continue|advance|pursue)|not to move forward|decided to (move|proceed|go) (forward )?with other|move forward with (other|another) (candidates?|applicants?)|will not be (moving|proceeding|offering|advancing)|(not|unable to) (be )?(offer|extend)(ing)? (you )?(a|an|the) (position|offer|role|internship)|not been selected|were not selected|no longer (under )?consideration|position has been filled|filled the position|regret to inform|pursue other candidates|other candidates (whose|who)/i,
  },
  {
    status: "offer",
    re: /\boffer (letter|of employment)|pleased to (extend|offer)|we('|’)d like to offer|congratulations.{0,40}offer/i,
  },
  {
    status: "interview",
    // Adjusted: bare "next steps"/"next round" was removed (it fired on newsletters);
    // it now needs an interview/hiring context, e.g. "next steps in our hiring process".
    re: /schedule (an? |your )?(interview|call|chat|time)|invit(e|ation) to (an? )?interview|next (step|round)s? (in|of|for) (the |our |your )?(interview|hiring|process|recruit)|phone screen|availability for|interview (invitation|request|confirmation)|hirevue|codesignal|online assessment|coding challenge|video interview/i,
  },
  {
    status: "applied",
    re: /thank you for (applying|your application|your interest)|application (received|confirmation|submitted)|we('|’)ve received your application|received your application/i,
  },
];

export function classifyEmail(m: MailLite): { status: SuggestedStatus; reason: string } | null {
  const text = `${m.from_addr} ${m.subject} ${m.snippet}`;
  if (MARKETING.test(text)) return null;
  for (const rule of RULES) {
    const hit = rule.re.exec(text);
    if (hit) return { status: rule.status, reason: `${rule.status} rule matched "${hit[0]}"` };
  }
  return null;
}

// ---------- company matching ----------

const LEGAL_SUFFIXES = new Set(["inc", "llc", "ltd", "corp", "corporation", "co", "company", "group", "holdings", "the"]);
const ROLE_STOPWORDS = new Set([
  "the", "and", "for", "with", "intern", "internship", "summer", "fall", "spring", "role", "position",
  "job", "co", "op", "coop", "bs", "ba", "remote", "hybrid", "2026", "2027", "2028", "2029",
]);

/** Lowercase, drop parenthetical text, turn punctuation into spaces, drop legal suffixes. */
export function normalizeCompany(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && !LEGAL_SUFFIXES.has(w))
    .join(" ");
}

/** Lowercase words separated by single spaces, so whole-word search is a padded `includes`. */
function normalizeText(s: string): string {
  return ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

/**
 * Search keys for a company: the full normalized name and its first two words (multi-word),
 * each also with spaces removed so "Northwind Bank" matches "northwindbank.com". Single words must be >= 4 chars.
 */
function companyKeys(company: string): string[] {
  const n = normalizeCompany(company);
  if (!n) return [];
  const words = n.split(" ");
  const keys = new Set<string>();
  if (words.length >= 2) {
    const firstTwo = words.slice(0, 2).join(" ");
    for (const k of [n, firstTwo]) {
      keys.add(k);
      keys.add(k.replace(/ /g, ""));
    }
  } else if (words[0]!.length >= 4) {
    keys.add(words[0]!);
  }
  return [...keys];
}

/** Split "Display Name <addr@domain>" (or a bare address) into its display name and domain. */
function senderParts(from: string): { name: string; domain: string } {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/);
  const name = m ? m[1]!.trim() : "";
  const addr = m ? m[2]! : from;
  const at = addr.lastIndexOf("@");
  return { name, domain: at >= 0 ? addr.slice(at + 1) : "" };
}

function companyMatches(company: string, m: MailLite): boolean {
  const keys = companyKeys(company);
  if (keys.length === 0) return false;
  const { name, domain } = senderParts(m.from_addr);
  const haystacks = [name, domain, m.subject, m.snippet].map(normalizeText);
  return keys.some((k) => haystacks.some((h) => h.includes(` ${k} `)));
}

function roleTokens(text: string): string[] {
  return normalizeText(text)
    .trim()
    .split(" ")
    .filter((t) => t.length >= 3 && !ROLE_STOPWORDS.has(t) && !/^\d+$/.test(t));
}

const CLOSED = new Set(["rejected", "withdrawn", "skipped"]);
const isClosed = (status: string) => CLOSED.has(status.trim().toLowerCase());

/**
 * The tracked application an email is about, or null. Skips `skipped` rows. With several candidates:
 * prefer the one whose role words overlap the subject, then non-closed, then the most recent last_update.
 */
export function matchApp(m: MailLite, apps: AppLite[]): AppLite | null {
  const matched = apps.filter((a) => a.status.trim().toLowerCase() !== "skipped" && companyMatches(a.company, m));
  if (matched.length <= 1) return matched[0] ?? null;

  const subjectTokens = new Set(roleTokens(m.subject));
  const overlap = (a: AppLite) => roleTokens(a.role).filter((t) => subjectTokens.has(t)).length;
  const best = Math.max(...matched.map(overlap));
  const pool = best > 0 ? matched.filter((a) => overlap(a) === best) : matched;

  const open = (a: AppLite) => (isClosed(a.status) ? 0 : 1);
  return [...pool].sort((x, y) => open(y) - open(x) || y.last_update.localeCompare(x.last_update))[0] ?? null;
}

/** Inbox links require a unique match. Ties across requisitions are left for the user. */
export function matchRecruitingMessage<T extends AppLite>(mail: MailLite, apps: T[]): T | null {
  const matches = apps.filter((app) => app.status !== "skipped" && companyMatches(app.company, mail));
  if (matches.length <= 1) return matches[0] ?? null;
  const words = new Set(roleTokens(mail.subject));
  const score = (app: T) => new Set(roleTokens(app.role).filter((word) => words.has(word))).size;
  const bestScore = Math.max(...matches.map(score));
  const best = matches.filter((app) => score(app) === bestScore);
  return bestScore > 0 && best.length === 1 ? best[0]! : null;
}

// ---------- forward-only suggestions ----------

const RANK = new Map<string, number>([
  ["drafted", 0],
  ["held", 0],
  ["applied", 1],
  ["ghosted", 1],
  ["interview", 2],
  ["offer", 3],
  ["hired", 4],
]);

/** Whether a row currently at `current` may move to `to`. Only forward moves are allowed. */
function canMove(current: string, to: SuggestedStatus): boolean {
  const cur = current.trim().toLowerCase();
  const rank = RANK.get(cur);
  switch (to) {
    case "rejected":
      return cur === "drafted" || cur === "applied" || cur === "ghosted" || cur === "interview";
    case "applied":
      return cur === "drafted" || cur === "held";
    case "interview":
      return rank !== undefined && rank < 2;
    case "offer":
      return rank !== undefined && rank < 3;
  }
}

const time = (d: string) => {
  const t = Date.parse(d);
  return Number.isNaN(t) ? 0 : t;
};

/** One suggestion per tracker row: the newest qualifying email wins. Result is sorted newest first. */
export function suggestUpdates(mails: MailLite[], apps: AppLite[]): Suggestion[] {
  const newestFirst = [...mails].sort((a, b) => time(b.date) - time(a.date));
  const claimed = new Set<AppLite>();
  const out: Suggestion[] = [];

  for (const m of newestFirst) {
    const c = classifyEmail(m);
    if (!c) continue;
    const app = matchApp(m, apps);
    if (!app || claimed.has(app) || !canMove(app.status, c.status)) continue;

    claimed.add(app);
    out.push({
      emailId: m.id,
      company: app.company,
      role: app.role,
      source: app.source,
      unverified: /^(spam|trash)$/.test(m.category ?? ""),
      from: m.from_addr,
      subject: m.subject,
      date: m.date,
      currentStatus: app.status,
      suggestedStatus: c.status,
      reason: c.reason,
    });
  }
  return out;
}
