# Setup: the steps only you can do

Do these in any order. When you're done, run `bun run doctor` (or open **Setup** in the dashboard) and every line should be green.

Secrets live in two git-ignored places: `.env` and `secrets/`. Never commit or share them.

---

## 1. Canvas notifications
Canvas emails your school address. If you set up the school inbox through Apple Mail (step 7), the dashboard reads those emails directly and there is nothing to do here. Otherwise, forward your school mail to a Gmail account you connect in step 4.

## 2. Canvas calendar feed (~1 min)
1. Open your school's Canvas site (the `CANVAS_BASE_URL` in `.env`, e.g. https://canvas.example.edu) → **Calendar**.
2. Bottom of the right sidebar → **Calendar Feed** → copy the URL.
3. Paste it into the box on the dashboard's **Setup** page and press Save (or put it in `.env` as `CANVAS_ICS_URL=...`). The link has a private token: don't paste it anywhere else.

## 3. Check for Canvas API tokens (~1 min)
1. Canvas → **Account → Settings** (`<CANVAS_BASE_URL>/profile/settings`).
2. Scroll to **Approved Integrations**. Is there a **+ New Access Token** button?
   - **Yes:** create one (Purpose: `College Dashboard`, Expires: end of the term). Copy it into `.env` as `CANVAS_TOKEN=...`. This turns on grades, announcements and files.
   - **No / grayed out** (some schools turn student tokens off): leave it blank and set `CANVAS_TOKEN_BLOCKED=true`. The feed covers due dates.

## 4. Google Cloud sign-in for the app (~10 min, one time)
This lets the dashboard read your Calendar, Gmail and Drive. Access is **read-only**: it can't send, delete or edit anything.

1. Go to https://console.cloud.google.com, signed in with the Google account you want to connect.
2. Project picker (top left) → **New Project** → name it `College Dashboard` → Create, and select it.
3. **APIs & Services → Library**. Search for and **Enable** each of these:
   - Gmail API
   - Google Calendar API
   - Google Drive API
4. **Google Auth Platform** (left menu; older consoles call it "OAuth consent screen") → **Get started**:
   - App name `College Dashboard`, support email = your Gmail
   - Audience: **External**
   - Contact email = your Gmail → Create
5. **Audience** page → **Test users** → add each Gmail address you plan to connect. The app stays in **Testing**: Google's sign-in expires every 7 days, and the dashboard shows a **Reconnect** banner the day before. *(To make sign-ins permanent later, publish the app. That needs a public home page and privacy-policy URL in Branding; then set `GOOGLE_TESTING_MODE=false` in `.env`.)*
6. **Clients** → **Create client** → Application type **Desktop app** → name `dashboard` → Create.
7. Click **Download JSON** and save it as:
   `secrets/google-oauth-client.json` inside this project folder
8. Once the dashboard is running, open **Setup → Connect Google account**:
   - Sign in. On "Google hasn't verified this app", click **Continue**. Google hasn't reviewed your personal app, but it's yours.
   - Repeat for any other Google account you want to connect. Accounts run by an organization may be blocked by their admin from using unreviewed apps. If so, skip them.

## 5. Candidate profile, job sources and application documents

1. Copy `examples/profile.example.md` somewhere private (for example `~/job-search/profile.md`), rewrite it with your own facts, and set `PROFILE_PATH` to it. The AI ranker and the application drafter read this file, so keep every claim true. Its optional **Protected Experience** block lists employers whose resume bullets may only state approved figures and must never name internal projects; the dashboard rejects drafts that break those rules.
2. Set `GRADUATION_DATE` (e.g. `December 2029`) and, if you would ever state a different date for a single application, `GRADUATION_ALTERNATIVES`.
3. `JOB_SEARCH_DIR` (default `data/job-search`) holds the application tracker (`job_search_tracker.csv`), feed state in `job_scraper/`, tailored resumes in `cv/` and cover letters in `cover_letters/`. It is created on first run and seeded with the one-page resume template and the example feed rules from `examples/`. You can point it at an existing folder instead, including a checkout of an agent job-search framework such as [ai-job-search](https://github.com/MadsLorentzen/ai-job-search), which the optional **Extended search** uses.
4. Set `JOB_EMPLOYER_BOARDS` to watch specific public ATS boards. Use a comma-separated list such as `greenhouse:cloudflare:Cloudflare,ashby:notion:Notion`. The supported provider prefixes are `greenhouse`, `lever`, and `ashby`. Set `APPLY_RESUME_PATH` to a PDF if you want Autofill to use an existing résumé when a tailored document is unavailable.

The dashboard never types portal passwords. When an application page asks you to sign in or create an account, Autofill stops and you do that step yourself (your browser's password manager works in the workspace tabs).

The dashboard can run its AI workflows through either a signed-in Claude Code CLI or the Codex CLI included with the ChatGPT Mac app. Open the **AI** page to choose the default provider and tune the model used for drafting, form answers and job search. The same choice controls the embedded chat panel. No API key is required.

## 6. Handshake and school links
Set `HANDSHAKE_URL` to your school's Handshake host (e.g. `https://example.joinhandshake.com`). Sign in once in the desktop app's browser; the Jobs page then reads Handshake searches through that session, read-only. `CAREER_SITE_URL`, `SCHOOL_MAIL_URL` and `HOME_AREA_CITIES` add a career-center button, a school mail quick link and a home-area location filter. These are read when the UI is built, so run `bun run build` after changing them.

## 7. School inbox through Apple Mail (optional, ~10 min)
Many schools block forwarding and IMAP, but Apple Mail can sync a Microsoft 365 school account. The dashboard then reads Mail's local index (read-only, nothing leaves your Mac). Skip this step if your school mail already reaches a connected Gmail.

**a. Add your school account to Apple Mail**
1. Open **Mail** → menu **Mail → Add Account…** → **Microsoft Exchange** → Continue.
2. Name: your name, Email: your school address (the one in `SCHOOL_EMAIL`) → **Sign In** → choose **Sign In** (not "Configure Manually").
3. Complete your school's Microsoft login and any multi-factor prompt.
4. Tick **Mail** only (leave Contacts/Calendars/Reminders/Notes off) → **Done**.
5. Leave Mail open a few minutes so it downloads your inbox. (If Microsoft says *"Need admin approval"* or blocks Apple Mail, your school does not allow it; use forwarding to Gmail instead.)

**b. Give the dashboard's runtime Full Disk Access**
macOS protects Mail's data, so the program that runs the dashboard (bun) needs permission.
1. **System Settings → Privacy & Security → Full Disk Access**.
2. Click **+**, press **Cmd+Shift+G**, paste `~/.bun/bin/bun`, then **Open**. Make sure its toggle is **on**.
*Trade-off: this applies to anything bun runs on its own (like the dashboard service), not only the dashboard. Commands you start from Terminal still use Terminal's permissions.*

**c. Start the always-on service**
```bash
bun run service:install
```
This starts the dashboard at login and restarts it if it crashes, running as the bun you just gave access. In Chrome, open http://localhost:4321 → ⋮ → **Cast, save and share → Install page as app** to give it its own window and Dock icon.

Check with `bun run doctor`: **School inbox (Apple Mail)** should be green. To remove the service: `bun run service:uninstall`.
