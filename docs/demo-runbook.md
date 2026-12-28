# Demo runbook

Two scripts on the deployed demo: the **short demo** (a new program, its content and a Teams class) and, below it, the
**full walkthrough** of the university's seven use cases. Both are rehearsed through the real interface (see "Rehearsal"
at the end).

**No passwords are in this document.** The demo accounts sign in with credentials held by Sagar Patel (Secret Manager);
never paste them into slides, chat or screen-shared notes.

## Short demo: a new program, its content and an online class (AP-DEMO-08)

**Address:** <https://academiapath.peer-consulting.com>. If it does not open, use
<https://academiapath-web-871079669510.us-central1.run.app>: same data and accounts, but sign in again.

Labels are in English with the Spanish ones in parentheses. Use one browser profile (or private window) per account:

| Account | Does | Clicks · page loads |
| --- | --- | --- |
| Administrator, `admin@academiapath.example` | Steps 1, 2 and 4: course, people, approval | 27 · 7 |
| Instructor, `instructor@academiapath.example` | Steps 3 and 5: document, lesson, class | 23 · 5 |
| Student, `student@academiapath.example` | Step 6: study and join | 7 · 5 |

**Content needs two people.** Whoever submits content cannot approve it, so the instructor submits and the administrator
approves. The design team account (`reviewer@academiapath.example`) can do step 3 instead of the instructor once it is
enrolled, but it cannot create classes.

**The day before:** administrator › **Integrations** › Microsoft Teams: **Who skips the lobby** (Quién entra sin pasar por
la sala de espera) is **Everyone** (Todos) and **Who can present** (Quién puede presentar) as you need it: with **Organizer
only**, a teacher who joins with another account cannot share a screen. For classes created earlier, **Apply to upcoming
classes** (Aplicar a las próximas clases). Then create a class in a course made for testing and open its Join link as a
guest: the Teams policies of the Microsoft 365 tenant can still make guests wait.

### 10 minutes before

- [ ] Open the address and sign in to the three windows. The first page can be slow after a quiet period. Five failed
      sign-ins block an email for 15 minutes. Choose **EN** or **ES** in each window.
- [ ] Administrator › **Integrations** (Integraciones):
  - **Microsoft Teams** › **Check connection** (Comprobar conexión) says **Working** (Funciona). If it says **Reconnect
    needed** (Requiere reconexión), click **Connect again** (Volver a conectar) and sign in with the organizer's Microsoft
    account.
  - **Live class platform** › **Current platform** (Plataforma actual) is **Microsoft Teams**. If not, choose it ›
    **Save platform** (Guardar plataforma).
- [ ] On the laptop: a PDF with selectable text (not a scan), headings and definitions ("X is …"), up to 20 MB.
- [ ] Also on the laptop: the link of a meeting made by hand in the Teams app, for "If Teams fails".
- [ ] A program code and a subject code that are not used yet (check **Programs & subjects**, Programas y asignaturas).

### Steps

1. **Administrator: the course.** **Admin overview** (Resumen administrativo) › **New course** (Nuevo curso):
   - **1. Program** › **Create a new one** (Crear uno nuevo): code and name. **Program type** (Tipo de programa) starts on
     Academic: choose **Certification** (Certificación).
   - **2. Subject** (Asignatura): code, title and three **Sections** (Secciones), one per line.
   - **3. Offering** (Curso ofertado): the term, code and title are suggested. The last term is suggested even if it has
     ended; that does not affect this demo. **Status**: choose **Published** (Publicado); it starts on Draft.
   - **Create and open the course** (Crear y abrir el curso).
2. **Administrator: the people.** **Enrollments** (Matrículas) › **Enroll a user** (Matricular a un usuario): the
   instructor's email as **Instructor** (Docente), then the student's as **Student** (Estudiante) › **Enroll** each time.
   Leave this window here.
3. **Instructor: the content.** Reload **Home** (Inicio) and open the course.
   - **Upload a document** (Subir un documento): the first section and **Main study document for this section** are
     already chosen. Title, file › **Upload and extract text** (Subir y extraer texto) › **Open the document** (Abrir el
     documento).
   - The study pack is already built. Click **Submit for review** (Enviar a revisión) **twice**: in **Study pack**
     (Paquete de estudio) and in **Review** (Revisión). The page names who can approve.
   - Back to the course › first section › **Add content** (Agregar contenido): a title and a text › **Save draft**
     (Guardar borrador) › open the lesson › **Submit for review**.
4. **Administrator: the approval.** **Open** (Abrir) › **Waiting for review** (Pendiente de revisión):
   - The document › **Approve** (Aprobar) **twice**: in **Study pack** and in **Review**.
   - Back to the course › the lesson › **Approve**.
5. **Instructor: the class.** **Live classes** (Clases en vivo). Live online, 1 hour and **Create a Microsoft Teams
   meeting automatically** (Crear una reunión de Microsoft Teams automáticamente) are already set.
   - Title, and **today's date** (the form starts on tomorrow's).
   - Start time in **America/Lima**: East Africa Time minus 8 hours, so 19:15 EAT is 11:15 AM. Start within 15
     minutes, or the student's button does not show yet.
   - **Visibility** (Visibilidad): **Published** › **Add event** (Agregar evento). Expected: "Event saved. Microsoft
     Teams meeting created; its link is the classroom link."
6. **Student.** Reload **Home** and open the course. It has the tabs **Overview**, **Cheat sheet**, **Chapters**, **Mock
   exam** and **Study assistant** (Resumen, Hoja de repaso, Capítulos, Simulacro de examen, Asistente de estudio).
   - **Chapters**: open the lesson, then **Start studying** (Empezar a estudiar) on the study pack.
   - **Live classes** › **Join Microsoft Teams** (Unirse a Microsoft Teams).

### If Teams fails

- **The class is saved but a red message says the Teams meeting was not created:** in that class, **Edit** (Editar) ›
  untick **Create a Microsoft Teams meeting automatically** › paste the hand-made link in **Virtual classroom link**
  (Enlace del aula virtual) › **Save changes** (Guardar cambios). A Teams link still shows **Join Microsoft Teams**.
- **Teams is not connected, or keeps failing:** administrator › **Integrations** › **Live class platform** › **Other
  (paste the link)** (Otra (pegar el enlace)) › **Save platform**. The instructor reloads **Live classes** and pastes the
  link in **Meeting link** (Enlace de la reunión). Set the platform back to Microsoft Teams afterwards.

### If a deploy fails

The site stays up: a new version gets traffic only after it passes its tests, and a failure leaves people on the previous
one. Database migrations run before the deploy; that is safe because, by policy, they only add. Go on with the demo, and
tell Sagar that the **Deploy to Cloud Run (demo)** run is red (its last step says which version serves).

### Roll back

If a deploy passed but the site misbehaves, Sagar (or someone Sagar authorizes) runs **Actions › Roll back (manual) › Run
workflow** on GitHub. Both services return to the previous version in a minute or two, with the same data and accounts;
then reload the page. The faulty change must be reverted before the next merge. Details: `infra/README.md`.

# Full walkthrough: the seven use cases (AP-DEMO-07)

A click-by-click guide to the university demo script, with the interface in **Spanish** (English labels in parentheses).
It uses Google Meet, which the deployed server is **not** set up for (see "Deployed-demo data"); there, do UC4 as in step 5
of the short demo.

## Accounts by role

| Role | Sign-in email | Used for |
| --- | --- | --- |
| Administrator | `admin@academiapath.example` | Integrations, academic structure, users, approval, publication, audit log |
| Design team | `reviewer@academiapath.example` | Lesson, assignment, document approval |
| Instructor | `instructor@academiapath.example` | Live session, recordings, documents, grading, at-risk, certificate |
| Student | `student@academiapath.example` | Join button, recordings, study packs, tutor, submission, grades |

New students created during the demo use made-up `@academiapath.example` addresses; one of them is activated live.
Students have **no Google accounts**, which is why recordings must be shared by link (below).

## Prepare the day before (administrator)

1. **Extend term 2026-2; don't create a new term.** The seeded term `2026-2` ends on **December 11, 2026**. Extending it
   keeps the seeded courses running, and running courses are the ones that show at-risk flags.
   - Go to **Estructura académica** (Academic structure) › year 2026 › click `2026-2`.
   - In **Editar periodo** (Edit term), set **Fecha de fin** (Ends on) past the demo day.
   - Click **Guardar periodo** (Save term). Expected: "Periodo 2026-2 guardado."
2. **Google Meet.**
   - Go to **Integraciones** (Integrations) › **Conectar cuenta de Google** (Connect Google account) and sign in with
     the organizer (IT training) account.
   - Expected: **Estado** (Status) **Conectado**, and **Grabación automática** (Automatic recording) starting with
     "Activada" ("On").
   - This needs the Google OAuth client and token key on the API. See the checklist in `infra/README.md`. If the page
     says **No configurado** (Not configured), use the fallback in UC4.
3. **Recordings must be shareable.** Meet saves each recording in the organizer account's Drive ("Meet Recordings").
   AcademiaPath links to it and changes no sharing.
   - In that Drive, share each recording, or the whole "Meet Recordings" folder, as **"Anyone with the link"**,
     **Viewer**.
   - Without this, the student's link opens a Google access request.
   - Do it after each rehearsal session, and again after the live session.
4. **Shared rubric** (if you prefer not to create it live in UC3). Go to **Rúbricas compartidas** (**Shared rubrics**) ›
   **Nueva plantilla**:
   - Title "Rúbrica del mapa del servicio".
   - Criterion "Claridad", 6 points › **Calificar por niveles de desempeño** (Grade by performance levels) › levels
     "Excelente" 6 and "En desarrollo" 0.
   - **Agregar criterio** › "Completitud", 4 points.
   - **Guardar plantilla**.
5. **Communication content**, in the seeded course `ITIL4-F-2026-2-A`, which already has announcements, calendar
   events, a forum and groups from the seed. Add today's items so UC7 shows fresh content:
   - (Instructor) **Inicio del curso** › **Ver todos** next to "Anuncios del curso" › one published announcement, for
     example "Bienvenida a la sesión en vivo".
   - (Instructor) **Clases en vivo** (**Live classes**) › one published event this week.
   - (Student) **Comunicación** (**Discussion**) › **Foro** › reply to a seeded topic.
   - (Student) **Comunicación** › **Mensajes** › one message to the instructor.
   - (Instructor) **Comunicación** › **Grupos** › check that the demo student is in a group, so **Mis grupos** (in the
     profile menu, behind the initials) lists it.
6. **One certificate in a seeded course** (`PMF-2026-2-A`, where the demo student's graded work is released). Only
   courses of a **certification** program issue certificates (AP-PROG-01); `PMF-2026-2-A` belongs to the program `GTI`.
   - (Administrator) **Estructura académica** › `GTI`: **Tipo de programa** must be **Certificación** (the course page
     shows a **Certificación** badge). If it says **Académico**, choose **Certificación** › **Guardar programa**. An
     academic course has no **Certificados** link and its page says "Este curso no emite certificados".
   - As the instructor, open the course › **Certificados** (Certificates).
   - Policy: tick **Certificados activados**, untick completion, tick **Exigir una nota final del curso publicada**.
     Fill in the issuer name › **Guardar política**.
   - The demo student's row must say **Cumple los requisitos** (Eligible) › **Emitir certificado** (Issue certificate).
   - Open the number › **Página de verificación** (Verification page). Keep that `/verify/…` link for UC7.
7. **Laptop:** a PDF and a Word (.docx) file with selectable text (not scans), under 20 MB, in Spanish.

## Pre-demo checklist (30–40 minutes before)

- [ ] Sign in once with each role, each in its own browser profile or private window. This also wakes Cloud Run, whose
      first request after a quiet period can be slow. Sign-in is limited to 5 failed attempts per 15 minutes per
      email.
- [ ] Switch every window to **ES**. The EN/ES switch is in the header of every screen, including the activation and
      verification pages.
- [ ] Know where things are (AP-UI-02):
  - The top bar has **Inicio**, **Mis cursos**, **Calendario**, the Messages and bell icons, EN/ES and the profile menu
    (initials). The profile menu holds **Mis certificados**, **Mis grupos**, **Preferencias de notificación** and
    **Cerrar sesión**.
  - Inside a course, a student's sidebar has six links: **Inicio del curso**, **Clases en vivo**, **Comunicación**,
    **Calificaciones**, **Asistente de estudio** and **Certificados**.
  - Staff also see the **Docencia** (Teaching) and **Gestión del curso** (Course admin) groups. Administrators see the
    **Personas**, **Académico**, **Comunicaciones** and **Sistema** groups.
- [ ] **Integraciones** shows **Conectado**.
- [ ] Term `2026-2` ends after today (step 1 above).

## UC1 — Academic structure (administrator, 4 min)

1. **Resumen administrativo** › **Nuevo curso** (**New course**). The three steps are on one page:
   - **1. Programa** › **Crear uno nuevo**: code, name and **Tipo de programa** (**Certificación** for a certification
     program such as a professional certificate, **Académico** for a degree).
   - **2. Asignatura**: code, title and **Secciones** (Sections), one per line, for example "Unidad 1 · Fundamentos" and
     "Unidad 2 · Práctica".
   - **3. Curso ofertado**: the current term, the code and the title are suggested; typing replaces them. **Estado**
     **Borrador** is the default.
2. **Crear y abrir el curso**. The new course's page opens.
3. To show the hierarchy: **Estructura académica** (**Academic structure**) lists the program, its subject and the
   offering under the term. **Programas y asignaturas** creates and edits programs and subjects where they are listed.
4. **Matrículas** (Enrollments) on the new course's page opens its management page. Enroll
   `instructor@academiapath.example` as **Docente** (Instructor) and `reviewer@academiapath.example` as **Equipo de
   diseño** (Design team).

## UC2 — Students (administrator, then a new student, 5 min)

1. **Usuarios** › **Matrícula masiva (CSV)** (Bulk enroll (CSV)) › choose the course.
2. Paste into **Filas CSV**. Paste the **header line first**; without it every line is read as `email[,role]`:

   ```text
   email;given_name;family_name
   ana.demo@academiapath.example;Ana;Demo
   luis.demo@academiapath.example;Luis;Demo
   student@academiapath.example;;
   ```

3. **Vista previa** (Preview). Expected: "1 existentes por matricular · 2 cuentas nuevas · 0 ya matriculados · 0 con
   errores".
4. Tick **"Verifiqué la identidad de estos estudiantes…"**. The deployed demo hands links over through the
   administrator; until this box is ticked, **Aplicar matrículas** (Apply enrollments) stays disabled.
5. **Aplicar matrículas**. The activation links are offered **once** as **Descargar enlaces de activación (CSV)**.
6. **Usuarios** › open a new student › tick the identity check › **Crear un nuevo enlace de activación** (Create a new
   activation link). Any earlier link stops working. Copy the link.
7. In a private window, open the link. Enter **Nueva contraseña** twice › **Activar cuenta** › **Ir a iniciar sesión** ›
   sign in.

## UC3 — Content, review, publication (administrator and design team, 7 min)

1. The shared rubric: create it as in "Prepare" step 4, or show the one created there.
2. (Design team) Open the course › **Unidad 1** › **Agregar contenido**. The type is **Lección de texto** (Text lesson).
   - Title, then the toolbar **Título** (Heading) and **Negrita** (Bold).
   - **Vista previa** › **Guardar borrador**.
3. **Agregar contenido** › type **Tarea (entrega de texto)** (Assignment (text submission)):
   - Title, instructions, **Fecha y hora de entrega** (a week ahead).
   - **Aplicar plantilla** › choose the template › **Aplicar** › **Guardar borrador**.
4. Open each item › **Enviar a revisión** (Submit for review). The page says another reviewer must approve it.
5. (Administrator) Open each item › **Aprobar**. Expected: "Aprobado. Los estudiantes ya pueden leer este contenido."
6. **Cursos y matrículas** › **Gestionar** on the course › **Publicar curso** › **Confirmar**. Expected: "Curso
   publicado. Los estudiantes matriculados ya pueden abrirlo."

## UC4 — Live class with an automatic Google Meet (instructor, then student, 4 min)

1. (Instructor) **Clases en vivo** (**Live classes**) › **Nuevo evento**:
   - **Tipo** **En vivo en línea**, **Número de sesión** 1, **Duración** 1 hora and **Crear Google Meet automáticamente**
     are already set.
   - Title, today's date (the form starts on tomorrow's) and a start about 10 minutes from now.
   - **Visibilidad** Publicado.
   - **Agregar evento**. Expected: "Evento guardado. Google Meet creado; su enlace es el enlace del aula."
2. (Student, ES) **Clases en vivo**:
   - **Unirse a Google Meet** (**Join Google Meet**) shows from 15 minutes before the start, with "Empieza pronto: ya
     puedes unirte", then "En vivo ahora" once the session starts.
   - In EN these read "Starting soon — you can join now" and "Live now".
3. **Fallback:** if Google Meet is not connected, the automatic box is off. Paste a Meet link into **Enlace del
   aula virtual (opcional)** (Virtual classroom link). Any other link shows **Unirse a la clase** (**Join class**).

## UC5 — Recordings, documents and study packs (instructor, design team, student, 10 min)

1. **Recording import.** Once the session has ended and Google has produced the recording:
   - Opening **Clases en vivo** › **Grabaciones** (**Live classes** › **Recordings**) imports it as "Recording – <date and
     time>". This title is in English in both languages.
   - The student sees it under Session 1, and the bell (**Notificaciones**) shows the notification.
   - Staff can force a check: **Gestionar grabaciones (n/10)** › **Buscar grabaciones ahora**.
   - Remember to share the recording by link ("Prepare" step 3).
2. (Instructor) Course page › **Subir un documento** › section, title, file › **Subir y extraer texto**. Do this for the
   PDF, then the DOCX, in the same section:
   - Each section has one main study document, the only one that gets a study pack. For the PDF, **Documento principal
     de estudio de esta sección (crea el paquete de estudio)** is ticked (the section has none yet); for the DOCX it is
     not: the DOCX is a material that students open or download.
   - Then **Enviar a revisión** on each.
3. (Design team) Open each document › **Aprobar**. Students see nothing until this.
4. (Student) Open the PDF: its file (**Descargar original**) and "**Paquete de estudio próximamente**" (Study pack coming
   soon), until its study pack is approved in step 6. Open the DOCX: its file only. Students never see the raw extracted
   text or a summary on a document page.
   - **Preguntar al tutor guiado sobre este documento** answers by quoting the approved document. The tutor is labelled
     "Asistente de estudio guiado — basado en reglas, sin IA generativa"
     (Guided study assistant — rule-based, no generative AI).
5. (Instructor) The PDF's page › **Paquete de estudio** (Study pack), built automatically at upload:
   - Show the quality figures, **Eliminado del documento** (removed pages, with **Restaurar página**) and **Vista previa
     como estudiante**.
   - **Contrastar con el texto original** (closed by default) shows the extracted text, to check the pack against it.
     Only staff see it.
   - **Simulacro de examen**: questions, **Tiempo límite (minutos)** and **Nota mínima (%)** › **Guardar**.
   - **Enviar a revisión**.
   - The DOCX's page says it is a material; **Marcar como documento principal de estudio** would make it the main one
     (do not click it in the demo).
6. (Design team) The PDF's page › **Paquete de estudio** › **Aprobar**. The label reads "Paquete de estudio — creado a
   partir del documento con reglas fijas, sin IA generativa · revisado por el equipo del curso".
7. (Student) The PDF's page, or **Inicio del curso** › **Capítulos** (an academic course lists its sessions without
   tabs): "0 / n módulos dominados" and each module with its state (**Sin empezar · Leyendo · Practicando ·
   Dominado**; on the course home, open **Módulos**). **Empezar a estudiar** opens the reader:
   - a key term › **Preguntar al asistente de estudio**; a **Comprobación rápida** (it marks the section as read);
   - the tabs **Tarjetas** (**Lo sé** / **Otra vez**, **Para hoy**, **Mis errores**), **Práctica** (one question at a
     time, **Ver en el lector**) and **Simulacro** (exam mode with the palette and timer, or practice mode);
   - **Inicio** › **Lo que sigue**: next live class, next deadline, flashcards due today and **Seguir estudiando**.
   - **Inicio del curso** of a certification course (AP-PROG-02): **Resumen** (the exam facts, from the mock exam's
     settings; a course whose study packs have no exam questions shows them once the instructor fills in **El examen**
     on the course page), **Hoja de repaso** (key points and terms), **Capítulos**, **Simulacro de examen** and
     **Asistente de estudio**. Staff see the same page with **Ver como estudiante**.
8. (Instructor) The PDF's page › **Estadísticas del paquete de estudio**: students who started and mastered each module,
   the average best practice score and the most-missed questions.
9. (Administrator, optional) **Paquetes de estudio** (**Study packs**, under administration): every main study document
   of every course with its pack status. **Crear los paquetes que faltan** builds drafts for existing courses a few at a
   time, with a progress bar, **Detener** and **Continuar**; failures show **Reintentar**. Each draft is then reviewed
   and approved on its document page, as in steps 5–6.

## UC6 — Submission, grading, release (student, then instructor, 4 min)

1. (Student) Open the assignment. The rubric shows its levels before submitting. **Entregar tarea** › **Confirmar
   entrega**.
2. (Instructor) **Entregas** › **Calificar**:
   - Choose a level for "Claridad", points for "Completitud", and a comment.
   - **Guardar calificación**. Expected: "Calificación guardada: 9 / 10 (18.0 / 20), calculada por el servidor."
3. Before release, the student sees no grade on the assignment or in **Calificaciones** (**Grades**).
4. (Instructor) **Publicar calificaciones de la tarea**.
5. (Student) The released grid and comment appear. **Calificaciones** shows 18.0 / 20.

## UC7 — Follow-up, communication, audit, certificates (5 min)

1. (Instructor) **Estudiantes en riesgo** (**At-risk students**):
   - Show the notice (students never see the flags), the **Umbrales** (thresholds) and **Exportar CSV**.
   - Use the seeded course `ITIL4-F-2026-2-A` for real flags; a brand-new course has no history.
2. (Student) The course home's latest announcements and **Ver todos**, then **Clases en vivo**, **Comunicación**
   (tabs **Foro**, **Mensajes**, **Grupos**) and **Mis grupos** in the profile menu. Show them in
   `ITIL4-F-2026-2-A`, which has the seeded and prepared content.
3. (Administrator) **Registro de auditoría**:
   - Filter by the course and the actions **Contenido aprobado**, **Curso publicado** and **Calificaciones
     publicadas**.
   - Each entry shows who and when; **Detalles** opens the recorded data.
4. Open the `/verify/…` link from "Prepare" step 6 in a private window. Expected: "Este certificado es válido." with
   the recipient, course, period, issuer and number.
5. Show the course page on a phone, or the browser at 390 px wide. It fits the screen without sideways scrolling.

## Fallbacks

- **Google Meet not connected or failing:** paste a Meet link (UC4 step 3). If Meet itself fails, any `https://`
  meeting link works with **Unirse a la clase**. Recordings can still be added by hand in **Gestionar grabaciones**.
- **Study packs and the tutor are not generative AI.** They select and quote approved material and say so. A scanned
  document without text has no study pack ("No se pudo crear el paquete de estudio").
- **A document page shows no text to students:** that is intended. Students read the main document's study pack once it
  is approved, and open or download every file.
- **A PDF yields few flashcards or questions:** the study pack only uses clear definitions ("X es…", "se define como…").
  Use a PDF with a glossary or definitions; the pack still offers the reader without them.
- **A page shows an error:** reload once. If it persists, go on and note the time for Sagar.
- Do not change data with a cloud console, a database tool or a script during the demo.

## Say this clearly (honest limitations)

- The guided tutor and study packs are deterministic and quote course material; neither is generative AI. Flashcards, practice tests and the mock exam are ungraded and never reach the gradebook.
- Virtual classes are external (Google Meet, Zoom, Teams…). Recordings stay in the organizer's Drive and are linked,
  not hosted.
- Activation links are handed over by an administrator after confirming identity; there is no e-mail delivery.

## Deployed-demo data the script still needs

Checked read-only against the seed code, the deployment configuration and the workflow logs. Nothing was read from the
deployed database or GCP.

- Term `2026-2` ends December 11, 2026, so no seeded term covers later dates: extend it ("Prepare" step 1). The short
  demo works without that; the at-risk report and the overview's current term do not.
- Live classes: the deployment of December 23, 2026 reported the Microsoft Teams secrets set and the Google Meet secrets
  not set. Whether an administrator has connected the Microsoft account and chosen Teams is shown only in
  **Integraciones** (the short demo's 10-minute check).
- Recordings shared "anyone with the link" in the organizer's Drive.
- The shared rubric template: the seed creates none.
- Today's communication items in `ITIL4-F-2026-2-A`. The seed provides older announcements, events, a forum, groups
  and messages, if the deployed data was created by a seed run that included them.
- A certificate policy and one issued certificate in `PMF-2026-2-A`: the seed creates none.
- `GTI` as a **certification** program on the deployed data: a fresh seed creates it so (and `CDIA` academic). On
  existing data, migration 0053 made a program certification only if one of its courses had certificates switched on
  or had issued any; otherwise set it in "Prepare" step 6.
- A PDF and a DOCX on the presenting laptop. For a rich study pack, the PDF should have headings and definitions or a
  glossary.
- The seeded assignments' deadlines have passed, so submit only to the assignment created in UC3.

## Rehearsal (automated)

`e2e/demo-new-program.test.ts` runs the short demo in English and in Spanish (there the design team does step 3) with a fake
Microsoft and no term covering today. It checks the click and page-load counts above, that nobody approves their own
content, that the student sees nothing unapproved, and both answers to "If Teams fails".

`e2e/demo-rehearsal.test.ts` runs ENV and UC1–UC7 in Spanish on a disposable database with the synthetic seed and a
fake Google. It covers connect → automatic Meet → recording imported → student notified, the PDF's study pack reviewed,
approved, started from the course home and shown in **Lo que sigue**, the staff insights, the audit entries of its own
approvals, publication and grade release, a certificate and its verification page, and the course page at 390 px.

```bash
E2E_PG_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/postgres bash e2e/run.sh test e2e/demo-new-program.test.ts e2e/demo-rehearsal.test.ts
```

- `DEMO_REHEARSAL_REPORT=<file.json>` writes a timing report (full walkthrough).
- `DEMO_REHEARSAL_SHOTS=<directory>` saves screenshots.

Both also run in the full browser suite and the pull-request **Quality gates**. They prove the flow on synthetic data;
they are not a check of the deployed environment and do not replace manual QA.
