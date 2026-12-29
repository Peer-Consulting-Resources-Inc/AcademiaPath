# AcademiaPath demo walkthrough (local, synthetic data)

This walkthrough presents the LMS end to end on a developer machine: three published courses in term 2026-2, the five
roles, review and approval, quizzes and assignments with server-side grading and release, the study assistant and course
documents.

- **Everything is synthetic.** Accounts use the reserved `academiapath.example` domain and the names "Demo …". All
  course material, documents, answers and grades were written for this demo. There are no real student or institutional
  records.
- **No generative AI.** The study assistant, the document summaries and the study briefs are deterministic local
  programs that quote the approved course material or the document. No AI model or external service is called. The UI
  says so next to their output: **"Guided study assistant — rule-based, no generative AI"** (study assistant), **"Extractive
  summary — no generative AI"** (document summary) and **"Selected from the document — not written by AI"** (study
  brief); in Spanish **"Asistente de estudio guiado — basado en reglas, sin IA generativa"**, **"Resumen extractivo —
  sin IA generativa"** and **"Seleccionado del documento — no escrito por IA"**.
- **Local only.** Nothing is deployed. The seed refuses to run when `NODE_ENV=production` or when `DATABASE_URL` points at
  a non-local host.

## 1. Set up

Prerequisites: Node.js 22.19+, pnpm 10 and a local PostgreSQL 16 server.

```bash
pnpm install
createdb academiapath_demo
```

In your own uncommitted root `.env` (start from `.env.example`), set:

```bash
DATABASE_URL=postgresql://localhost:5432/academiapath_demo
DEV_SEED_PASSWORD=<choose a local password of at least 12 characters>
```

Then:

```bash
pnpm db:migrate
pnpm db:seed:demo
pnpm dev
```

Open http://localhost:3000/login.

`pnpm db:seed:demo` does four things:
- creates or updates the synthetic accounts, using the same process as `pnpm db:seed:dev`
- drives the real API in-process as those signed-in users to build the dataset
- prints the course IDs and how many records it created or found
- writes two files for the live upload step to `~/.academiapath/demo-files` (override with `DEMO_FILES_DIR`, which must be outside the repository)

Uploaded documents are stored in `DOCUMENT_STORAGE_DIR` (default `~/.academiapath/documents`). Use the same value for `pnpm db:seed:demo` and `pnpm dev`.

**Re-running.** The seed is idempotent. A second run finds every program, term, subject, course, enrollment, activity, attempt, submission, grade and release, and creates nothing. It never deletes data and never reverts a decision made in the UI. For example, content you approved or returned during a rehearsal stays that way.

**Restoring the starting state.** Use a separate database: drop and recreate `academiapath_demo`, then run `pnpm db:migrate` and `pnpm db:seed:demo` again. Never point the seed at a shared or institutional database.

## 2. Accounts

Every account signs in with the `DEV_SEED_PASSWORD` you set in your local `.env`. No password is stored in the repository. Running the seed again with a new value changes the password of these synthetic accounts only.

| Account | System role | ITIL 4 Foundation | Project Management Fundamentals | Introduction to AI | ITIL evening group (draft) |
| --- | --- | --- | --- | --- | --- |
| `admin@academiapath.example` | Administrator | – | – | – | – |
| `reviewer@academiapath.example` | User | Design team | Design team | Design team | Design team |
| `instructor@academiapath.example` | User | Instructor | Instructor | Instructor | Instructor |
| `ta@academiapath.example` | User | Non-editing instructor | Non-editing instructor | **Student** | – |
| `student@academiapath.example` | User | Student | Student | Student | Student (not visible: draft) |
| `learner.a@academiapath.example` | User | Student | Student | – | – |
| `learner.b@academiapath.example` | User | Student | – | Student | – |

`ta@` shows course-specific roles: it grades in ITIL and Project Management but is a student in Introduction to AI.

**Cloud demo (Cloud Run).** The same accounts, created by the one-off seed job `academiapath-seed-demo`:
- Each of the five role accounts has its own random password, kept in the Secret Manager secret `academiapath-demo-credentials`. There is no shared `DEV_SEED_PASSWORD`.
- `learner.a@` and `learner.b@` have no password and cannot sign in.
- For retrieving the passwords and the release steps, see [`infra/README.md`](../infra/README.md), "Demo users and courses".
- The files for the live upload step (step 14) are not on the cloud: generate them locally with `pnpm db:seed:demo`, which writes them to `~/.academiapath/demo-files`.

## 3. What the seed creates

**Academic structure (year 2026).**
- Terms: `2026-1` (Semestre 2026-1) and `2026-2` (Semestre 2026-2).
- Reusable programs: `GTI` IT Service and Project Management, and `CDIA` Data Science and Artificial Intelligence.
- Subjects (course templates) and their 2026-2 offerings:

| Offering | Subject | Program | Status | Language |
| --- | --- | --- | --- | --- |
| `ITIL4-F-2026-2-A` ITIL 4 Foundation | `ITIL4-F` | GTI | Published | English |
| `PMF-2026-2-A` Project Management Fundamentals | `PMF` | GTI | Published | English |
| `IAI-2026-2-A` Introduction to Artificial Intelligence | `IAI` | CDIA | Published | Spanish |
| `ITIL4-F-2026-2-B` ITIL 4 Foundation (evening group, not yet published) | `ITIL4-F` | GTI | Draft | – |

Each published course has:
- three visible sections plus one hidden section of instructor notes
- approved text lessons and a safe external reference link (Wikipedia)
- a quiz mixing single-choice, multiple-choice and true/false questions
- an assignment with a rubric and a due date (4 Dec 2026, 23:59 Lima time)
- one uploaded synthetic document (PDF or Word) with an approved extractive summary

Content in review states, used to demonstrate review permissions. Content review is off by default (AP-REBUILD-01): steps 4,
14 and 15 need it on (**Course setup → Content review before students see it → Turn review on**). While it is off, submitted
items are listed as **Ready to publish** and any editor publishes them with one click:

| Course | Item | State |
| --- | --- | --- |
| ITIL 4 Foundation | Lesson "Change enablement" | Submitted, awaiting the design team |
| ITIL 4 Foundation | "Facilitator notes for module 2" (hidden section) | Draft |
| Project Management Fundamentals | Lesson "Earned value basics" | Returned with a reviewer comment |
| Introduction to AI | Lesson "Redes neuronales: intuición básica" | Submitted, awaiting the design team |

Student work, graded on the server:

| Course | Student | Quiz | Assignment | Released to the student? |
| --- | --- | --- | --- | --- |
| ITIL 4 Foundation | learner.a | 4/4 | 8/10 | Yes (20 and 16 out of 20) |
| ITIL 4 Foundation | learner.b | 1/4 | Submitted, needs grading | No |
| ITIL 4 Foundation | student | – | – | Left for the live demo |
| Project Management | student | 3/4 | 9/10 | Yes (15 and 18 out of 20) |
| Project Management | learner.a | – | 7/10 | No (graded after the release) |
| Introduction to AI | learner.b | 4/4 | 9/10 | Yes |
| Introduction to AI | student | 2/4 | – | No |
| Introduction to AI | ta (as a student) | 1/4 | – | No |

Announcements and calendar (AP-025), in ITIL 4 Foundation and institution-wide. Dates are relative to when the seed runs, in Lima time (America/Lima):

| Item | Scope | State |
| --- | --- | --- |
| Announcement "Bienvenidos al módulo de práctica" | ITIL 4 Foundation | Published and pinned (instructor) |
| Announcement "Recordatorio: entrega de la tarea" | ITIL 4 Foundation | Scheduled for 08:00 three days after seeding; students cannot see it before then |
| Announcement "Cierre del semestre 2026-2" | Institution | Published (administrator) |
| Event "Sesión de repaso en vivo: ITIL 4" | ITIL 4 Foundation | Published, 19:00–20:30 two days after seeding |
| Event "Fin del semestre 2026-2" | Institution | Published, all day on 11 Dec 2026 |

The assignment due date (4 Dec 2026) also appears in the course calendar; due dates come only from approved assignments.

Messages (AP-026), in ITIL 4 Foundation, sent through the API. The matching in-app notifications are created by the API:

| Conversation | Messages |
| --- | --- |
| Direct: `student@` ↔ `instructor@` | Question about the assignment, and the instructor's reply (left unread for the student) |
| Direct: `learner.b@` ↔ `ta@` | Question about a grade, and the teaching assistant's reply |
| Course conversation | Instructor welcome, a question from `learner.a@`, and the instructor's answer |

Students also get notifications for the published announcements and their released grades.

Course forum (AP-027), in ITIL 4 Foundation, posted through the API:

| Topic | Content |
| --- | --- |
| "Bienvenida y normas del foro" | Pinned instructor topic, announced to the class (students and teaching staff get a notification) |
| "¿Cuál es la diferencia entre la cadena de valor y un flujo de valor?" | Question from `student@`, the instructor's answer and a peer response from `learner.a@` to that answer |
| "Formato del examen de práctica (cerrado)" | Question from `learner.b@`, answers from `ta@` and the instructor; locked by the instructor |

Student groups (AP-028), in ITIL 4 Foundation, created by the instructor through the API:

| Group | Members | Private discussion |
| --- | --- | --- |
| Equipo Alfa | `student@`, `learner.a@` | "Plan del caso práctico (Equipo Alfa)" by `student@`, with a reply from `learner.a@` and one from the instructor |
| Equipo Beta | `learner.b@` | "Borrador del Equipo Beta (privado)" by `learner.b@`, with a reply from `ta@`; Equipo Alfa cannot see it |

## 4. Demo script

Course paths below are relative to http://localhost:3000. The seed prints each course's ID, and the **My courses** and **Dashboard** pages link to every course.

### Administrator
**1. Sign in as the administrator.** Sign in as `admin@academiapath.example`. You land on **Admin overview** (`/admin`), and the sidebar shows **Administration**.

**2. Open the academic hierarchy.** Go to **Administration → Academic structure** (`/admin/academics`). In **Hierarchy**, keep academic year 2026 and select term 2026-2. The term shows its 4 offerings and both programs (GTI with 3 offerings, CDIA with 1). Select a program to see its subjects and offerings.

**3. Review programs, terms and offerings.**
- **Programs & subjects** (`/admin/programs`) lists GTI and CDIA with their subjects, and creates and edits them. **New course** (`/courses/new`) goes from a program to an open course on one page.
- **Courses & enrollments** (`/admin/courses`) lists the four 2026-2 offerings, including the draft evening group, and their enrollments.
- **Course setup** (`/admin/setup`) creates terms, programs, subjects and offerings through the same API.

### Design team
**4. Review submitted material** (content review on). Sign in as `reviewer@academiapath.example`.
- The **Dashboard → Content review** panel counts items awaiting review in ITIL 4 Foundation and Introduction to AI.
- Open ITIL 4 Foundation. Its review queue lists **Change enablement**. Open it and, under **Review decision**, choose **Approve**. **Return with comments** requires a comment.
- In Project Management, the instructor sees the returned lesson "Earned value basics" with the reviewer's comment ("Returned for changes: …").
- Instructors cannot approve: the API refuses with 403.

### Instructor
**5. Teaching dashboard.** Sign in as `instructor@academiapath.example`. **Dashboard → Teaching** lists the courses taught, including the draft evening group, with grading counts.

**6. Quiz and assignment workflows.** Open ITIL 4 Foundation → Module 3.
- **Module check: ITIL 4 foundations** shows the questions and answer key (staff only) and the results computed by the server (learner.a 4/4, learner.b 1/4).
- **Mapping a service to the value chain** shows the rubric, the due date and the submissions (learner.b needs grading).

### Non-editing instructor
**7. Grade without editing content.** Sign in as `ta@academiapath.example`.
- **Dashboard → Read & grade** lists ITIL 4 Foundation and Project Management.
- In ITIL 4 Foundation, open the assignment, grade learner.b's submission against the rubric and choose **Save grade**.
- There is no **Add content** or edit control, and the API refuses content changes from this role.
- Open Introduction to AI: here `ta@` is a student, so there is no gradebook and only approved content is shown.

### Student
**8. Enrolled courses.** Sign in as `student@academiapath.example`. **My courses** shows ITIL 4 Foundation, Project Management Fundamentals and Introduction to Artificial Intelligence. The draft evening group, hidden sections, drafts, submitted and returned items are not shown.

**9. Read an approved lesson.** In ITIL 4 Foundation, open Module 2 → **The four dimensions of service management**.

**10. Complete the quiz and the assignment.**
- In Module 3, open the quiz and choose **Start quiz**. Answer, then choose **Submit attempt** → **Confirm submission**. The browser never receives the answer key; the API scores the attempt.
- Open **Mapping a service to the value chain**, write a short answer and choose **Submit assignment** → **Confirm submission**.

### Instructor
**11. Release grades.** Sign in as `instructor@` (releasing is for instructors only; `ta@` can grade but not release). In ITIL 4 Foundation:
- Grade the student's assignment.
- Choose **Release assignment grades**. Then release the quiz with **Release quiz grades** on the quiz page, or **Release** in its **Gradebook** column.

Release publishes the current grades of every graded student for that activity. Students see only what has been released.

### Student
**12. See released grades.** As `student@`, open ITIL 4 Foundation → **My grades**. The released quiz and assignment appear on the 0–20 scale with feedback. Project Management Fundamentals already shows released grades (15 and 18). Introduction to AI shows the quiz as not yet released.

**13. Use the study assistant.** Open ITIL 4 Foundation → **Study assistant** (labelled "Guided study assistant — rule-based, no generative AI"). Its responses follow the interface language: switch **EN** / **ES** in the header. Quoted course material is never translated.
- Ask "What are the four dimensions of service management?". The answer cites approved lessons of this course only.
- Ask about "change enablement" before that lesson is approved: it is not cited.
- In Introduction to AI it answers in Spanish from the Spanish lessons, for example "¿Qué es el aprendizaje supervisado?".

### Instructor
**14. Upload a document and refresh its extractive summary.** As `instructor@`, open ITIL 4 Foundation → **Document library** → **Upload a document**.
- Choose a section, for example Module 3, and the file `~/.academiapath/demo-files/itil-continual-improvement.pdf`. For Project Management, use `pm-stakeholder-map.docx`.
- The API checks the file, extracts its text and creates an extractive summary (labelled "Extractive summary — no generative AI") that quotes the document with page references.
- **Refresh summary** creates a new summary revision.
- Choose **Submit for review** (content review on) or **Publish**.

### Design team
**15. Approve the new content** (content review on). As `reviewer@`, open the uploaded document (or the "Change enablement" lesson, if not approved in step 4) and choose **Approve**.

### Student
**16. Open the approved document.** As `student@`, open the document in ITIL 4 Foundation. The approved summary and **Download original** are available. Unapproved revisions are never shown to students.

### Announcements and academic calendar (AP-025)
**17. Instructor publishes an announcement.** As `instructor@`, open **Dashboard → Teaching → New announcement** for ITIL 4 Foundation (or **Course → Announcements**).
- Enter a title and a plain-text message and choose **Save draft**. The draft is listed with the status **Draft**; students cannot see it.
- Choose **Publish now**. **Schedule** instead sets a future date and time in an explicit time zone (America/Lima by default); the seeded reminder shows the **Scheduled** state. **Pin**, **Edit** and **Archive** are also available.

**18. Student sees it and marks it read.** As `student@`, the **Dashboard → Announcements and upcoming events** panel shows the new announcement with an **Unread** badge and the unread count. Open it (or go to **Announcements** in the sidebar) and choose **Mark as read**; the unread count goes down and stays down after reloading. The scheduled reminder is not listed until its publication time.

**19. Instructor creates an event.** As `instructor@`, open ITIL 4 Foundation → **Calendar** (or **New event** on the dashboard). Enter a title, the date, start and end times and the time zone, choose **Published** and **Add event**. **Hidden** events are visible to staff only; a published event can later be hidden or **cancelled** (students then see it struck through as cancelled), and only never-published events can be deleted.

**20. Student sees it on the calendar.** As `student@`, open **Calendar** in the sidebar. The agenda groups upcoming events and the assignment due date by day, each with its time zone; the **Course** filter narrows it to one enrolled course. The institutional "Fin del semestre 2026-2" all-day event appears on 11 Dec 2026 (use **Next 30 days**).

Administrators publish institution-wide announcements and events under **Administration → Announcements & calendar**. Non-editing instructors (`ta@`) read every announcement and event of their courses but cannot publish; program managers and the design team get no publishing rights from their grants. No e-mail or push notifications are sent.

### Messaging and notifications (AP-026)
**21. Student reads and replies.** As `student@`:
- The sidebar shows unread badges beside **Messages** and **Notifications**, and the dashboard shows the same counts.
- Open **Messages**: the conversation with Demo Instructor shows *1 unread*. Open it; the badge clears.
- Write a reply and choose **Send**.
- Open ITIL 4 Foundation → **Messages** → **Course conversation** to read the course conversation and post a question.

**22. Instructor answers and moderates.** As `instructor@`:
- **Notifications** lists the new direct message and the course-conversation message. Notifications never include message text or grade values.
- Open the direct message from **Messages** and answer it.
- In the course conversation, use **Hide** on one message. Students then see "This message was hidden by an instructor".
- **Lock conversation** stops new posts until it is unlocked.

**23. Non-editing instructor.** As `ta@`, answer Demo Learner B in **Messages**. The course conversation has no **Hide** or **Lock**: non-editing instructors take part but never moderate.

**24. Administrator.** As `admin@`, **Administration → Course messaging** shows each published course's conversation with its state and message count. The administrator can lock or unlock it but cannot read it. The design team (`reviewer@`) gets no access to private conversations.

New messages appear within a few seconds while a conversation is open. This is near-real-time polling (about every 8 seconds; badges every 30 seconds), not instant delivery.

### Course forum (AP-027)
**25. Student asks and replies.** As `student@`, open ITIL 4 Foundation → **Forum**:
- The pinned "Bienvenida y normas del foro" comes first. The locked "Formato del examen de práctica" shows **Locked** and has no reply box.
- Open the value-chain question: the instructor's answer has a peer response nested under it.
- Use **Reply** under the instructor's answer, then **Start a topic** with a new question. Your own post shows **Edit** for 30 minutes, until somebody replies.

**26. Instructor moderates.** As `instructor@`:
- **Notifications** shows the reply to the instructor's answer, without its text.
- In the student's new topic, answer it, then try **Pin**, **Lock** and **Hide** (with confirmation) and **Restore**. A hidden reply disappears for students, including from reply counts, search and notifications. Instructors see it marked **Hidden**.
- **Start a topic** with **Notify the class** checked to announce it.

**27. Other roles.** As `ta@`, reply in a topic: non-editing instructors take part but get no moderation buttons. As `admin@`, **Administration → Course forums** lists each published course's forum as counts only, with **Open forum** to moderate it; administrators cannot post. As `reviewer@`, the forum is not available: the design team has no access to student discussions.

### Student groups (AP-028)
**28. Student workspace.** As `student@`, open **My groups**:
- **Equipo Alfa** shows its members and an unread indicator.
- Open its workspace: the private discussion "Plan del caso práctico" has replies from Demo Learner A and the instructor.
- Reply, or start a new group discussion. Group discussions never appear in the course **Forum**.
- **Equipo Beta**'s workspace and discussion are "not available" to this account, even by direct URL.

**29. Instructor manages groups.** As `instructor@`, open ITIL 4 Foundation → **Groups**:
- Create a group, open it, add students with **Add students**, and remove one; **Membership changes** records each step.
- Open a group discussion to reply or moderate it (pin, lock, hide).
- **Archive group** keeps the workspace as read-only history; **Restore group** reopens it.

**30. Other roles.**
- `ta@` (non-editing instructor) sees every group and takes part in its discussions, but has no management controls.
- As `admin@`, **Administration → Student groups** shows counts per course, with **Manage groups**. Administrators manage groups but cannot read their discussions.
- `reviewer@` (design team) has no access to groups.
