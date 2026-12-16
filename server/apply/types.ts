/**
 * Shared contracts for the apply pipeline.
 *
 *   queue ──► draft (selected AI provider) ──► ready ──► fill (desktop app) ──► submitted
 *                                                     └──────► needs_you (review / unknown fields / captcha)
 *
 * The desktop app (Electron) does the browser work; the server owns state, files and the tracker.
 */

/** Everything a form might ask for. Lives in data/applicant.json (git-ignored); see applicant.example.json. */
export type Applicant = {
  firstName: string;
  lastName: string;
  preferredName?: string;
  pronouns?: string;
  email: string;
  phone: string;
  address: { line1?: string; city: string; state: string; zip?: string; country: string };
  links: { linkedin?: string; github?: string; website?: string };
  education: {
    school: string;
    degree: string;          // "Bachelor of Science"
    major: string;           // "Computer Science"
    minor?: string;
    gpa?: string;            // "3.28"
    startMonthYear?: string; // "August 2025"
    gradMonth: string;       // "May"
    gradYear: string;        // "2029"
  };
  currentEmployer?: string;
  currentTitle?: string;
  workAuthorizedUS: boolean;
  needsSponsorship: boolean;
  over18: boolean;
  willingToRelocate: boolean;
  coOpAvailableFrom?: string; // earliest confirmed co-op start, YYYY-MM-DD
  howDidYouHear: string;     // default answer for "How did you hear about us?"
  /** "decline" picks the decline/prefer-not option; any other string is matched against option text. */
  eeo: { gender: string; race: string; hispanic: string; veteran: string; disability: string };
};

export type Ats = "greenhouse" | "lever" | "ashby" | "workday" | "linkedin" | "generic";

export type FieldType = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file";

/** Input to the in-page filler: window.__dashFill(input) */
export type FillInput = {
  ats: Ats;
  profile: Applicant;
  /** Answers for free-text or custom questions, keyed by the question label as reported in FillReport.missing[].label. */
  answers: Record<string, string>;
  /** Plain-text cover letter for "cover letter" text boxes (when there is no file slot, or alongside it). */
  coverLetterText?: string;
};

/** Output of window.__dashFill. Elements are tagged data-dash-id="fN" so the app can address them. */
export type FillReport = {
  ats: Ats;
  filled: { label: string; value: string }[];
  /** Fields the filler could not answer. required=true blocks auto-submit. */
  missing: { dashId: string; label: string; type: FieldType; required: boolean; options?: string[] }[];
  /** File inputs to be set by the app through CDP (DOM.setFileInputFiles). */
  files: { dashId: string; kind: "resume" | "cover_letter" | "other"; label: string; required: boolean }[];
  /** data-dash-id of the final submit button, if found on this page. */
  submit: string | null;
  captcha: boolean;       // a visible captcha / challenge is present → hand off to the user
  confirmation: boolean;  // the page says the application was received
};

/** Output of window.__dashState(): cheap poll after clicking submit. */
export type PageState = { captcha: boolean; confirmation: boolean; errors: string[] };

/** Workday adapter: window.__dashWorkday(input) handles one page of the multi-step flow per call. */
export type WorkdayPage =
  | "job" | "start" | "signin" | "create_account" | "verify_email" | "my_information" | "my_experience"
  | "questions" | "voluntary_disclosures" | "self_identify" | "review" | "submitted" | "unknown";

export type WorkdayStep = {
  page: WorkdayPage;
  /** What the adapter did on this call, for the run log. */
  did: string[];
  /** data-dash-id of a password field the app must type into via CDP (never passed into page JS). */
  passwordFields: string[];
  files: FillReport["files"];
  missing: FillReport["missing"];
  /** data-dash-id to click to advance (Next / Create Account / Sign In / Submit), null if none. */
  next: string | null;
  /** true when `next` is the final Submit on the review page. */
  nextIsSubmit: boolean;
  captcha: boolean;
  /** Workday sent a verification email; the app must fetch the link from the inbox and open it. */
  needsEmailVerification: boolean;
  error?: string;
};

export type QueueStatus =
  | "opened" | "queued" | "drafting" | "draft_failed" | "skipped" | "ready" | "filling" | "needs_you" | "submitted" | "failed";

export type QueueItem = {
  id: number;
  /** Graduation date stated for this application only, instead of the profile default. */
  grad_override?: string | null;
  job_key: string | null;
  company: string;
  title: string;
  url: string;
  ats: Ats;
  status: QueueStatus;
  fit_score: number | null;
  verdict: string | null;
  cv_pdf: string | null;
  cl_pdf: string | null;
  cl_txt: string | null;
  note: string | null;
  log: string;
  created_at: string;
  updated_at: string;
};

export function detectAts(url: string): Ats {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return "generic"; }
  if (/(^|\.)greenhouse\.io$/.test(host)) return "greenhouse";
  if (/(^|\.)lever\.co$/.test(host)) return "lever";
  if (/(^|\.)ashbyhq\.com$/.test(host)) return "ashby";
  if (/(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$|(^|\.)workday\.com$/.test(host)) return "workday";
  if (/(^|\.)linkedin\.com$/.test(host)) return "linkedin";
  return "generic";
}
