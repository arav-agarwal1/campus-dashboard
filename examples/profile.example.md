# Candidate Profile

This is a fictional example. Copy it somewhere outside the repo (for example `~/job-search/profile.md`), replace every
section with your own facts, and point `PROFILE_PATH` at it. The AI ranker and the application drafter read this file
verbatim, so write it the way you would brief a careful recruiter: only true, verifiable claims.

## Candidate Profile

- **Name:** Alex Student
- **Contact:** alex.student@example.edu · 555-010-0100 · Springfield, IL · linkedin.com/in/example
- **School:** Example State University, B.S. Computer Science, minor in Statistics
- **Expected graduation:** December 2029 (set the same value as `GRADUATION_DATE` in `.env`)
- **GPA:** 3.6 / 4.0
- **Work authorization:** Authorized to work in the US; no sponsorship needed
- **Location:** Springfield, IL during the school year; open to relocating for summer internships
- **Target roles:** AI engineering, applied ML, data engineering and AI solutions internships

### Experience

- **Northwind Robotics** — AI Operations Intern (Jun 2026 – Present, remote)
  - Built an internal assistant that answers questions about maintenance manuals.
  - Automated a weekly reporting workflow for the operations team.
- **Example State University IT** — Student Developer (Jan 2026 – May 2026)
  - Maintained a course-scheduling web app (TypeScript, React, PostgreSQL).

### Projects

- **Study Buddy** (Python, FastAPI, OpenAI API, 2026): flashcard generator from lecture notes with retrieval over slides.
- **Bus Tracker** (TypeScript, Bun, SQLite, 2025): live campus shuttle arrival estimates.

### Skills

- Languages: Python, TypeScript, SQL, Java
- AI / ML: LLM applications, retrieval-augmented generation, evaluation, scikit-learn, PyTorch basics
- Infrastructure: Docker, Linux, GitHub Actions, AWS basics

### Leadership

- Vice President, Example State AI Club (2026 – Present)

## Deal-breakers

- Roles open only to graduate students (master's, MBA, PhD).
- No unpaid internships.
- Term-time roles must be remote or within commuting distance of Springfield, IL.

## Evaluation Framework

Score each posting 0–100 on:

- **Skills match (35%)**: required skills the candidate already has or can credibly tailor toward.
- **Experience match (25%)**: comparable projects or work.
- **Career goals (25%)**: how well the work fits the target roles above.
- **Growth and mentorship (15%)**: structured internship program, team size, learning opportunities.

Thresholds: 75+ Strong Fit, 60–74 Good Fit, 45–59 Moderate Fit, 30–44 Weak Fit, below 30 Poor Fit.
Draft only at 60 or higher.

## Protected Experience

Some employers only allow a few approved facts about your work to appear on a resume (for example under an NDA or a
communications policy). List them here. The drafter is told to follow these rules, and the dashboard rejects a resume
whose bullets for that employer contain a figure that is not an approved phrase, or any of the internal names listed.

- `employer` must match the organization in the resume's `\entry{...}` exactly.
- `title` (optional) must appear in that entry.
- `lead` (optional) requires this entry to be listed first under Experience.
- `allowedPhrases` are the only phrases with numbers that may appear in its bullets.
- `internalNames` are project or tool names that must never appear.

```json protected-experience
[
  {
    "employer": "Northwind Robotics",
    "title": "AI Operations Intern",
    "lead": true,
    "allowedPhrases": ["2+ hours a week", "every week since launch"],
    "internalNames": ["Project Atlas", "NW-Insight"]
  }
]
```
