# Demo runbook (AP-DEMO-06)

A click-by-click script for presenting AcademiaPath on the deployed demo environment: a new program and course, students,
content with a rubric template, a live class with Google Meet and a recording, document summaries, grading and the
at-risk report. Every step below was rehearsed through the real interface, on the production build with the synthetic
demo seed, by `e2e/demo-rehearsal.test.ts` (see "Rehearsal" at the end). It replaces the November 20 runbook
(`docs/demo-runbook-nov-20.md` now points here).

**No passwords are in this document.** The demo accounts sign in with the credentials Sagar Patel holds (Secret
Manager); never paste them into slides, chat or screen-shared notes.

## Accounts by role

| Role | Name shown in the app | Sign-in email | Used for |
| --- | --- | --- | --- |
| Administrator | Demo Administrator | `admin@academiapath.example` | Program, subject, course, staff, students, approval, publishing |
| Design team | Demo Reviewer | `reviewer@academiapath.example` | Lesson and assignment |
| Instructor | Demo Instructor | `instructor@academiapath.example` | Live session, recording, documents, grading, at-risk report |
| Non-editing instructor | Demo Teaching Assistant | `ta@academiapath.example` | Not needed for this flow |
| Student | Demo Student | `student@academiapath.example` | Join button, recordings, summaries, submission, grades |

New student accounts created during the demo use made-up `@academiapath.example` addresses (for example
`ana.demo@academiapath.example`); one of them is activated live.

## Pre-demo checklist (Sagar, 30–40 minutes before)

- [ ] **Demo accounts sign in.** Sign in once with each of the four roles you will show (administrator, design team,
      instructor, student), each in its own browser profile or private window. This also wakes the Cloud Run services:
      the first request after a quiet period can take several seconds. Sign-in is limited to 5 failed attempts per
      15 minutes per email.
- [ ] **A current term exists.** Administration › **Academic structure**: the year shows a term whose dates include
      the demo day. The seeded term `2026-2` ends on **December 11, 2026**; for a later demo, create the next term
      first (choose the year, then the term form on the year's page).
- [ ] **Assignment deadlines are in the future.** The three seeded demo assignments closed on December 5, so students
      can no longer submit to them. The flow below creates a new assignment due in a week; check its **Due date and
      time** when you create it, and do not demonstrate submissions on the seeded assignments.
- [ ] **A live session is scheduled about 10 minutes ahead** in the course you will show. The student's **Join Google
      Meet** button appears 15 minutes before the start ("Starting soon — you can join now") and stays until the end
      ("Live now"). If you create the session during the demo (step d), give it a start about 10 minutes later.
- [ ] **Google Meet link ready.** Create a meeting in Google Meet beforehand and copy its link
      (`https://meet.google.com/…`). Google Meet automation is **not configured**: the session form shows "Create
      Google Meet automatically" disabled with "Not configured on this server.", and Administration › **Integrations**
      says "Not configured". That is expected; paste the link instead.
- [ ] **A recording link ready** (any `https://` link to a video, for example a Google Drive file shared with the
      audience).
- [ ] **Two small documents on the presenting laptop**: a PDF and a Word (.docx) file with selectable text (not scans),
      under 10 MB.
- [ ] **A shared rubric template with levels**, if you prefer not to create it live (step c1).
- [ ] Decide which course shows the **at-risk report** (step g): a brand-new course has no history yet, so every student
      shows "No flags". A seeded course (for example `ITIL4-F-2026-2-A`) shows real flags: its assignment closed on
      December 5, so students without a submission are flagged for overdue work.

## The flow (about 35 minutes)

Times are what a presenter needs at a calm pace. In the automated rehearsal every page loaded in under 0.5 s locally
(none over 2 s); production speed was not measured (see "Not verified").

### a. Program, subject and course (administrator, 4 min)

1. Sidebar › **Academic structure**. Choose the **Academic year**, then click the current term (for example `2026-2`)
   in the hierarchy.
2. Under **New program**: **Code** (letters, digits and hyphens, for example `DIGSERV`) and **Name** › **Create
   program**. Expected: "Program … created." and the program appears in the hierarchy.
3. Click the program in the hierarchy. Under **New subject**: **Code**, **Title**, and **Sections** (one per line, for
   example `Unit 1 · Foundations` and `Unit 2 · Practice`) › **Create subject**.
4. Click the subject. Under **New offering in 2026-2** the **Course code** is suggested (`<subject code>-2026-2`) and
   **Status** is **Draft (staff only)** › **Create offering**. Expected: "Offering … created in 2026-2."
5. Next to the new offering click **Enrollments**: it opens the course's management page.
6. Under **Enroll a user**: **User email** `instructor@academiapath.example`, **Course role** Instructor › **Enroll**;
   then `reviewer@academiapath.example` as Design team › **Enroll**.

### b. Students (administrator, then a new student, 5 min)

1. Sidebar › **Users** › **New user**: **Given name(s)**, **Family name(s)**, **Email** › **Create user**. Repeat for 2–3
   students. (Alternatively, a CSV with `email;given_name;family_name` columns in step 2 creates new student accounts
   too, and offers their activation links once as a CSV download.)
2. **Users** › **Bulk enroll (CSV)**: choose the **Course**, and in **CSV rows** paste one email per line (an
   `email,role` header is allowed), including `student@academiapath.example` › **Preview**. Expected: "N existing to
   enroll · 0 new accounts · 0 already enrolled · 0 with errors" › **Apply enrollments**. Expected: "N students
   enrolled."
3. Activation: **Users** › open one new student › tick "I verified this person's identity and will give them the link
   privately." › **Create a new activation link**. Copy the **Activation link**.
4. In a private window open the link: **Activate your account** shows the account's email. Type a **New password**
   twice › **Activate account** › **Your account is active** › **Go to sign in** › sign in. Expected: the student's
   dashboard.

### c. Content, approval and publishing (administrator and design team, 7 min)

1. (Administrator, or before the demo) Sidebar › **Shared rubrics** › **New template**: a title, criterion 1 (for
   example "Clarity", 6 points) › **Grade by performance levels** › level titles (for example "Excellent" 6 and
   "Developing" 0) › **Add criterion** (for example "Completeness", 4 points) › **Save template**.
2. (Design team) Open the course from the dashboard. In **Unit 1** › **Add content**. A lesson starts as formatted text:
   type a **Title**, use the toolbar (**Heading**, **Bold**) in the body, then the **Preview** tab to show the result ›
   **Save draft**.
3. **Add content** again › **Content type** Assignment: **Title**, instructions, **Due date and time** (a week ahead) ›
   **Apply template** › choose the shared template › **Apply**. Expected: "Template “…” applied. Review the rubric, then
   save." with its levels › **Save draft**.
4. Open each of the two items › **Submit for review**. The page then says "You submitted this content, so another
   reviewer must approve it." A design-team member cannot approve their own work.
5. (Administrator) Open each item (the course page, or the links in "Waiting for review") › **Approve**. Expected:
   "Approved. Students can now read this content."
6. Sidebar › **Courses & enrollments** › **Manage** on the course › **Publish course** › **Confirm**. Expected: "Course
   published. Enrolled students can now open it."

### d. Live class with Google Meet and a recording (instructor, then student, 5 min)

1. (Instructor) Open the course › sidebar **Course calendar**. In **New event**: title, today's date (the form starts on
   tomorrow's), a start about 10 minutes from now and an end an hour later, **Visibility** Published, tick **This event is a teaching session**,
   **Session number** 1, **Virtual classroom link (optional)**: paste the Meet link › **Add event**.
2. (Student) Course › **Course calendar**: the session shows **Join Google Meet** with "Starting soon — you can join
   now" (from 15 minutes before the start; "Live now" once it starts). The button opens Meet in a new tab. A link
   that is not Google Meet shows **Join class** instead. Switch to **ES** to show "Unirse a Google Meet".
3. (Instructor) On the session in **Course calendar** › **Manage recordings (0/10)**: **Recording title** and
   **Recording link (https://)** › **Add recording**.
4. (Student) Sidebar › **Class recordings**: the recording is listed under Session 1. The bell (**Notifications**) shows
   the new-recording notification.

### e. Documents and summaries (instructor, design team, student, 4 min)

1. (Instructor) Course page › **Upload a document**: choose the **Section**, optionally a title, **Choose file** (the
   PDF) › **Upload and extract text**. Repeat for the DOCX. Each is uploaded as a draft.
2. (Instructor) Open each document › **Submit for review**. (Design team) open each › **Approve**.
3. (Student) Open the PDF: the **Summary** is labelled **Extractive summary — no generative AI** and every point quotes
   the document with its page. **Create study brief** opens a brief labelled **Selected from the document — not written
   by AI**. In Spanish: "Resumen extractivo — sin IA generativa" and "Seleccionado del documento — no escrito por IA".

### f. Submission, grading by levels, release (student, then instructor, 4 min)

1. (Student) Open the assignment: the rubric shows its levels before submitting. Write an answer › **Submit
   assignment** › **Confirm submission**.
2. (Instructor) Open the assignment › in **Submissions** click **Grade** next to the student. For "Clarity" choose a
   level (radio buttons), type points for "Completeness", add a **Comment on “Clarity” (optional)** › **Save grade**.
   Expected: "Grade saved: 9 / 10 (18.0 / 20), calculated by the server." › **Release assignment grades**.
3. (Student) Reopen the assignment: the released grid highlights the chosen level and shows the comment (also in ES).

### g. At-risk report (instructor, 2 min)

Course › sidebar **At-risk students**. Explain the notice (rule-based indicators, not judgements; students never see
them), the reasons, the CSV export and the thresholds. Use a seeded course for real flags (see the checklist).

## Fallbacks

- **Google Meet:** automation is not configured, so always paste a Meet link (step d1). If Meet itself fails, any
  `https://` meeting link works; the button then reads **Join class**.
- **Summaries and study briefs are extractive, not generative AI.** They select and quote sentences from the document
  and say so: "Extractive summary — no generative AI" and "Selected from the document — not written by AI". A document
  with no selectable text (a scan) has no summary; use a text PDF or DOCX.
- **Guided tutor:** "Guided study assistant — rule-based, no generative AI"; it quotes approved course content.
- **A page shows an error:** reload once; if it persists, move to the next step and note the time for Sagar.
- **Sign-in fails for a role:** the administrator can open any course and show the same staff pages.
- Do not change data with a cloud console, a database tool or a script during the demo.

## Known friction (not fixed)

| Severity | Friction | Workaround |
| --- | --- | --- |
| Medium | Bulk CSV enrollment only enrolls existing accounts; accounts are created one at a time. | Create the 2–3 accounts first (step b1), or before the demo. |
| Medium | A design-team member cannot approve content they submitted. | Approve as the administrator (step c5), or have the instructor author and the design team approve. |
| Medium | The at-risk report of a brand-new course shows "No flags" for everyone (no history). | Show it on a seeded course. |
| Low | A page opened without a session (the activation page) logs a 401 for the session check in the browser console. | Only visible with developer tools open. |

Fixed in AP-DEMO-06: "Enrollments" next to a new offering opens that course's management page (it opened the list of
all courses); the course's sidebar items are **Course announcements** and **Course calendar** (they were a second
"Announcements" and "Calendar"); the join badge says "Starting soon — you can join now" before the start (it said
"Live now" up to 15 minutes early); and the tutor button on a document says "about this document" (it said "lesson").

## Say this clearly (honest limitations)

- The guided tutor, document summaries and study briefs are deterministic and quote course material; none is
  generative AI. A real AI tutor is a later phase.
- Virtual classes are external links (Google Meet, Zoom, Teams…); AcademiaPath does not host video. Recordings are
  links to videos hosted elsewhere.
- Activation links are handed over by an administrator after confirming the person's identity; there is no e-mail
  delivery or self-registration.

## Not verified

- Speed on the deployed environment (Cloud Run scales to zero, so the first request can be slow: warm it up).
- The deployed demo data itself: this runbook relies on the seed code that created it (term `2026-2` ending December
  11, 2026, three assignments closed on December 5, no shared rubric template, no teaching session with a Meet link).

## Rehearsal (automated)

`e2e/demo-rehearsal.test.ts` runs this flow through the interface on a disposable database with the synthetic demo seed,
records each step's time, every page's load time and any browser console error:

```bash
E2E_PG_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/postgres bash e2e/run.sh test e2e/demo-rehearsal.test.ts
```

Set `DEMO_REHEARSAL_REPORT=<file.json>` for a timing report and `DEMO_REHEARSAL_SHOTS=<directory>` for screenshots. It
also runs in the full browser suite (`pnpm test:e2e`) and the pull-request **Quality gates**. It proves the flow on
synthetic data; it is not a check of the deployed environment and does not replace manual QA.
