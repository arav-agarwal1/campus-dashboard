# College Dashboard

A local, always-open command center for a college student: classes, assignments, email and the internship search in one window.

It runs entirely on your own Mac. A small Bun server syncs Canvas, Google Calendar, Gmail, Drive and your school inbox into a
local SQLite file, builds a ranked internship feed from public job lists, and drafts tailored resumes, cover letters and form
answers with the AI CLI you are already signed in to. An Electron shell puts the dashboard, a tabbed browser, an AI chat panel
and a form-filling engine side by side. Nothing is hosted, and you click every Submit button yourself.

Everything school- or person-specific (Canvas host, Handshake host, course prefixes, graduation date, candidate profile)
comes from `.env` and a Markdown profile, so it works for any student at any Canvas school.

## Features

- **Today**: classes and events, Canvas items due soon, unread important mail, and job actions waiting on you (follow-ups,
  interviews, offers), each one click from its assignment, application or message.
- **Courses & study**: per-course assignments, Canvas and Drive material, autosaved notes, and a resumable practice session
  (add questions or import tab-separated Q/A pairs; misses and time flags stay with the course).
- **Inbox**: Gmail (one or more accounts) plus your school inbox read from Apple Mail, auto-tagged as school, jobs, news and
  social, with your own regex tags. Recruiting mail is linked to the matching application when the match is clear.
- **Job feed**: postings from public internship lists (Simplify-format repos, speedyapply, Jobright, YC and VC job boards),
  employer Greenhouse/Lever/Ashby boards you choose, and Handshake through your own signed-in session. Postings are
  de-duplicated across boards, aged out, filtered for graduate-only roles and low pay, and ranked.
- **Ranking**: a fast keyword scorer, then an AI pass that scores the most promising postings against your full profile with
  the same rubric the drafter uses, calibrated against later draft scores. What you apply to versus remove nudges scores
  by at most ±10 points.
- **Apply queue**: one click drafts a tailored one-page LaTeX resume and cover letter for a posting, verifies the compiled
  PDF (template, page fill, section order, protected-experience rules), and records it in your tracker CSV.
- **Autofill**: fills Greenhouse, Lever, Ashby, Workday and generic application forms from your application profile,
  approved answers and documents, drafts answers to open questions, then stops for your review.
- **AI switcher**: Claude Code or the Codex CLI for chat, job search, drafting and answers, with per-task model settings,
  local token totals and live account usage limits. No API keys are stored.
- **Doctor**: `bun run doctor` (or the Setup page) checks every connection and tells you the next step.

## Architecture

```
  launchd (always on)                Electron desktop shell, or a pinned browser window
        |                                          |
  Bun + Hono API  <--------------- REST ----------- React + Vite UI
        |
  SQLite (data/dashboard.sqlite): cache of everything below
        |
  Connectors (server/connectors, scheduled in server/sync.ts)
   ├─ Canvas: ICS calendar feed, optional API token
   ├─ Google: Calendar, Gmail, Drive (read-only OAuth, your own Cloud project)
   ├─ Apple Mail / Apple Calendar: read from their local stores
   └─ Jobs: tracker CSV and job_scraper/ state in the job-search workspace
  Job pipeline (server/jobsearch.ts, job-ranking.ts, ai-rank.ts)
   ├─ fetch feeds and boards, dedupe, freshness and eligibility gates
   ├─ keyword rank, then AI rank against the candidate profile
   └─ learned preference nudge from what you apply to and remove
  Apply queue (server/apply)
   ├─ headless draft via Claude Code or Codex in the job-search workspace
   ├─ LaTeX compile and verification, tracker write-back
   └─ Gmail and Apple Mail status sync (interviews, rejections, offers)
  Desktop shell (desktop/)
   ├─ tabbed browser and AI chat as native web views
   ├─ Autofill engine with Greenhouse, Lever, Ashby, Workday and generic adapters
   └─ Handshake reader using the signed-in session, read-only
```

It is local rather than hosted because the pipeline reads and writes your own files, runs your signed-in AI CLI and LaTeX,
and drives a browser on the same machine.

| Path | What lives there |
|---|---|
| `server/` | Hono API (`index.ts`), config, SQLite schema, sync scheduler, job pipeline |
| `server/connectors/` | Canvas, Google, Apple Mail, Apple Calendar and job-file readers |
| `server/apply/` | Apply queue, drafting, resume verification, answers, tracker writes, application status |
| `web/` | React UI (Vite) |
| `desktop/` | Electron shell, Autofill engine, Handshake reader |
| `examples/` | Fictional candidate profile, resume template, example feed rules |
| `test/apply/` | Local mock ATS forms and Electron end-to-end Autofill tests |
| `scripts/` | Doctor and launchd service install/uninstall |

## Tech stack

Bun, TypeScript, Hono, bun:sqlite, React 19, Vite, Electron. Drafting uses LaTeX (`lualatex`) and Poppler (`pdfinfo`,
`pdftotext`). AI runs through a locally signed-in [Claude Code](https://claude.com/claude-code) or Codex CLI.

## Setup

Requirements: macOS (Apple Mail, Apple Calendar and launchd integrations are Mac-only; the rest runs anywhere Bun runs),
a recent [Bun](https://bun.sh), and for drafting a TeX distribution (MacTeX or BasicTeX plus `titlesec enumitem needspace`)
and Poppler (`brew install poppler`).

```bash
bun install
cp .env.example .env                                    # fill in the values below
mkdir -p ~/job-search && cp examples/profile.example.md ~/job-search/profile.md  # then rewrite it
bun run start                                           # builds the UI and serves http://localhost:4321
```

[SETUP.md](SETUP.md) walks through the one-time steps in detail.

### Environment variables

All values are placeholders; see [`.env.example`](.env.example) for the full list.

| Variable | Example | Purpose |
|---|---|---|
| `CANVAS_ICS_URL` | `https://school.instructure.com/feeds/calendars/user_….ics` | Canvas calendar feed (private link) |
| `CANVAS_BASE_URL` | `https://canvas.example.edu` | Your school's Canvas host |
| `CANVAS_TOKEN` | *(blank)* | Optional Canvas API token for grades, announcements and files |
| `SCHOOL_EMAIL` | `you@example.edu` | School inbox read from Apple Mail |
| `COURSE_SUBJECTS` | `CS,MATH,PHYS` | Course prefixes that count as courses |
| `PROFILE_PATH` | `~/job-search/profile.md` | Candidate profile read by ranking and drafting |
| `JOB_SEARCH_DIR` | `data/job-search` | Tracker, feed state, resumes and cover letters |
| `GRADUATION_DATE` | `December 2029` | Expected graduation used for eligibility and on resumes |
| `GRADUATION_ALTERNATIVES` | `May 2028,December 2028` | Dates you may state for a single application |
| `JOB_EMPLOYER_BOARDS` | `greenhouse:acme:Acme` | Employer ATS boards to poll |
| `HANDSHAKE_URL` | `https://example.joinhandshake.com` | Your school's Handshake host |
| `CAREER_SITE_URL`, `HOME_AREA_CITIES` | *(blank)* | Optional career-center button and home-area job filter |
| `AI_PROVIDER` | `claude` | `claude` or `openai` (Codex CLI); models are set per task |

### Google OAuth (your own Cloud project)

The dashboard never ships a client ID. Create one in your own Google Cloud project: enable the Gmail, Calendar and Drive APIs,
configure the consent screen as External with yourself as a test user, create a **Desktop app** OAuth client, and save its
JSON as `secrets/google-oauth-client.json`. Then use **Setup → Connect Google account**. Scopes are read-only. Apps left in
Testing mode need a reconnect every 7 days; the dashboard warns you the day before. Step-by-step instructions are in SETUP.md.

### Canvas

Paste the Calendar Feed link (Canvas → Calendar → Calendar Feed) on the Setup page. If your school lets students create
access tokens, add one as `CANVAS_TOKEN` for grades, announcements and files; otherwise set `CANVAS_TOKEN_BLOCKED=true`.

### Apple Mail (optional)

If your school blocks forwarding, add the school account to Apple Mail and give the `bun` binary Full Disk Access. The
dashboard reads Mail's local index read-only. Install the always-on service with `bun run service:install` so the
permission applies to the server process.

### Candidate profile and protected experience

`PROFILE_PATH` points at a Markdown file describing you: education, experience, projects, skills, deal-breakers and an
evaluation rubric. The AI ranker and drafter read it verbatim and are told to use only facts from it. Start from
[`examples/profile.example.md`](examples/profile.example.md) (a fictional student) and keep your real one outside the repo.

Some employers only allow a few approved facts about your work on a resume. The profile's optional `json protected-experience`
block lists them:

```json
[{ "employer": "Northwind Robotics", "title": "AI Operations Intern", "lead": true,
   "allowedPhrases": ["2+ hours a week"], "internalNames": ["Project Atlas"] }]
```

The drafter is instructed to follow these rules, and the resume verifier rejects a draft whose bullets for that employer
contain any figure outside `allowedPhrases`, mention an `internalNames` entry, use a different title, or (with `lead`) do not
list that employer first.

## Scripts

| Command | What it does |
|---|---|
| `bun run dev` | API with watch mode plus the Vite dev server |
| `bun run start` | Build the UI and serve it at http://localhost:4321 |
| `bun run doctor` | Check every connection and print the next setup step |
| `bun run service:install` / `service:uninstall` | Start the server at login with launchd / remove it |
| `bun run restart` | Rebuild the UI and restart the launchd service |
| `bun run desktop` | Run the Electron shell against the running server |
| `bun run app:install` | Package the desktop shell into `~/Applications` |
| `bun run test` | Unit tests (`bun test server`) |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run mock:apply` / `test:apply` | Mock ATS forms and the Electron Autofill end-to-end test |

## Privacy and safety

- Everything runs locally. Data stays in `data/` (SQLite, logs, job workspace), credentials in `.env` and `secrets/`; all
  three are git-ignored. Google access is read-only.
- AI calls go only through the CLI you are signed in to. Agent runs are confined to the job-search workspace, and runs that
  read untrusted posting text get no web access when the text is already saved.
- Autofill never types portal passwords and never solves CAPTCHAs: it pauses and hands the window to you. Review mode is the
  default, so nothing is submitted until you click Submit.
- Handshake and other signed-in sites are read through your own session at a human pace, read-only.

## License

MIT. The one-page resume template in `examples/templates/` is adapted from
[MadsLorentzen/ai-job-search](https://github.com/MadsLorentzen/ai-job-search) (MIT).
