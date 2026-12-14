# Study packs (AP-STUDY)

Every uploaded PDF (and DOCX/PPTX where the structure allows) becomes an interactive course module: a clean reader,
key terms, flashcards, two practice tests per module and a mock exam. This is the condensed master spec; follow it in
every phase. CLAUDE.md applies in full (no subagents, no model calls, no GCP calls, no merge without Sagar).

## Non-negotiables

1. **Deterministic, rule-based.** No AI model, no external service, no network. Every sentence a student reads comes
   from the document, cleaned (whitespace, hyphenation, bullets, ligatures, quotes) but never paraphrased or invented,
   and every item keeps its source page. Only interface wording is ours (EN/ES labels and question frames such as
   "Which term matches this definition?"; the pack stores the question `kind`, the UI phrases the frame).
2. **Generator boundary.** `StudyPackGenerator` (`apps/api/src/study-packs/types.ts`) has one implementation,
   `rules-v1` (`generator.ts`). Each pack stores `generator` and `generatorVersion`; the JSON schema is
   generator-neutral (same pattern as `documents/summary.ts` and `tutor/provider.ts`). No model generator.
3. **Human review.** A built pack is a draft. Staff edit or exclude items, submit, and another person approves
   (`content.review`, no self-approval, a return needs a comment). Students only ever see approved packs. Rebuilding
   creates a new draft revision; the approved one stays live until the new one is approved.
4. **Labels (EN/ES).** "Study pack — built from the document by fixed rules, no generative AI · reviewed by the course
   team". Rewritten items: "edited by the course team". The study assistant keeps "Guided study assistant —
   rule-based, no generative AI".
5. **Answer keys.** Payloads sent to students never contain the correct option or the explanations; the server checks
   each answer and returns correctness plus explanations. Notes are visible only to their author (Phase 2).
6. **Public repo.** No third-party course content in the repo or its tests: synthetic fixtures only
   (`apps/api/test/helpers/study-pack-fixtures.ts`). Local real files go in gitignored `e2e/private/` (never committed).
7. Summary, study brief, tutor, quizzes, gradebook and progress keep working unchanged unless a phase says otherwise.
   TypeScript in `apps/api` only; no new runtime, no paid services.

## Pipeline (`apps/api/src/study-packs/`, pure functions, unit-tested)

- **A. Structure capture** (`documents/pdf.ts`, `ooxml.ts`): PDF outline (bookmarks, 3 levels) and per-line
  `[fontSize, fontId]` hints (pdf.js exposes no bold flag: a font other than the body font is the emphasis hint); DOCX
  heading styles; PPTX slide titles. Stored in `course_documents.structure` (migration 0048). Older documents have
  none: text-only fallbacks apply.
- **B. Clean** (`clean.ts`): headers/footers = the same line (digits ignored) in the top 2 or bottom 3 lines of ≥30 % of
  pages, except full sentences of more than 8 words; bare page numbers there; TOC pages (dot leaders); front matter =
  pages before the first chapter (outline or "Module/Chapter/Capítulo/Unidad…" heading) when it starts within the
  first 30 %; back matter = from a References/Bibliography/Index page after the middle to the next chapter; lines with
  URLs, emails, phone numbers, legal notices (©, ISBN, trademarks, all rights reserved) or marketing
  ("Congratulations", "Visit…", second-person exclamations). Every removal is recorded (pages restorable; repeated
  lines once with a count). Language en/es by function words.
- **C. Structure** (`structure.ts`): modules from outline level 1 (≥2 chapters), else headings (numbering, larger
  font, emphasis, DOCX styles, slide titles, Title Case fallback), else one module named after the file. Sections are
  the next level. Caps: 20 modules, 15 sections per module (neighbours merged evenly, no text dropped). Wrapped lines
  joined, end-of-line hyphenation fixed, bullets (• ▪ – - *) and numbered items kept as list items.
- **D. Content** (`content.ts`): smart blocks only when clear — "Term: description" lists of 2–6 → cards, numbered
  1, 2, 3… → steps, "A vs B" + one paragraph each → comparison, pipe rows → table; else paragraphs. Reading cards ≤120
  words at block boundaries (long paragraphs split at sentences). Key takeaway + 5–8 key points per module, 2–4 per
  section (term-frequency ranking within the scope, repeated sentences penalised, never padded). Key terms from
  definition patterns (EN "X is/are a…", "refers to", "means", "is defined as", "X (ABC) is…"; ES "X es un/una…",
  "se define como", "se refiere a(l)", "consiste en", "significa"), glossary lines; term 1–6 words, definition 6–40;
  duplicates removed, glossary wins; examples from "For example / e.g. / Por ejemplo" within the next two sentences.
  Flashcards ≤30 per module: term, cloze, example, definition.
- **E. MCQ gates** (`questions.ts`): kinds `term_for_definition`, `definition_for_term`, `cloze`. Exactly 4 options,
  one correct, backed by a quoted sentence and page. Distractors: other terms (or definitions) of the module, else the
  pack; similar length; same form; never equal, substring, abbreviation or synonym (near-identical definition) of the
  answer; never named in the stem. No "all/none of the above", no NOT/EXCEPT. Rejections counted per gate:
  `too_few_distractors`, `answer_in_prompt`, `distractor_in_prompt`, `duplicate_option`, `negative_wording`,
  `length_mismatch`, `duplicate_question`. Correct positions balanced per block of four (seeded). Explanations for
  every option (correct: quote + page; wrong: that option's own definition). ≤36 questions per module. Quick check: one
  per section from that section. Practice tests: 10 + 10, else two halves ≥5, else one, else none (flags
  `few_questions`, `no_terms`, `one_practice_test`, `no_practice_test`); no question in both. Mock exam config:
  min(40, bank), 60 min, 65 %.
- **F. Determinism.** Seeded by the document SHA-256 (mulberry32); no clock. Same file + generator version → identical
  JSON (tested by hash). Stats per pack: pages kept/removed, lines removed, modules, sections, key points, terms,
  flashcards, questions, quick checks, practice tests, rejected per gate.
- **G. Schema.** `StudyPack` v1 in `packages/contract/openapi.yaml` (tag "Study packs", contract 0.52.0): modules →
  sections → reading cards → blocks; keyTerms; flashcards; questions; practiceTests; bankIds; mockExam; removed;
  stats. Items carry `excluded`/`edited`. Cap 2 MB (`too_large`).
- **H. Build trigger.** In the upload, after extraction and summary, in a worker (`build.ts`, 2 slots, 256 MB) with
  `min(STUDY_PACK_BUILD_TIMEOUT_SECONDS (20), upload budget left − 1.5 s)`. A failed or late build is stored as a
  `failed` revision (`no_text`, `no_content`, `too_large`, `timeout`, `error`); the upload never fails because of it.
- **I. CLI.** `pnpm --filter api study-pack:dry-run <file.pdf>` prints stats, timings and samples and writes JSON to
  gitignored `apps/api/.study-pack-dry-run/`.

## Persistence and API

Table `study_packs` (migration 0048): one row per revision; statuses `draft`, `submitted`, `approved`, `superseded`,
`failed`; at most one working (draft/submitted/failed) and one approved revision per activity; `restored_pages`,
`build_ms`, `pack_bytes`, submit/review columns. Endpoints under `/api/v1/courses/{id}/activities/{activityId}/`:

| Endpoint | Who | Notes |
| --- | --- | --- |
| `GET study-pack` | `content.viewUnapproved` | working revision with full pack; live revision metadata; permissions |
| `POST study-pack/build` | `content.edit` | retry/rebuild/restore pages (`restoredPages`); 409 while submitted; 10 per 10 min per person |
| `PATCH study-pack` | `content.edit` | ≤200 edits on the draft; `revision` must match; marks `edited`; 2 MB cap |
| `POST study-pack/submit` | `content.submit` | draft → submitted |
| `POST study-pack/review` | `content.review` | approve (not the submitter) or return (comment) |
| `GET study-pack/student` | readers of the document | approved outline; staff `?version=working` preview |
| `GET study-pack/student/modules/{moduleId}` | same | one module, no answer keys, excluded items left out |
| `POST study-pack/student/questions/{questionId}/check` | same | correctness + explanations; 120 per minute per person |

Audit actions: `study_pack.built`, `.regenerated`, `.edited`, `.submitted`, `.approved`, `.returned` (ids, counts and
field names only; never document text).

**Reader (Phase 2).** Route `/courses/{id}/activities/{activityId}/study` (`?section=m1s2`; `?segment=N` opens the
section holding that page; staff `?version=working` previews the draft, saving nothing). Migration 0049:
`study_pack_progress` (sections read, resume section) and `study_pack_notes` (private, 1–5,000 characters per section;
never audited or shown to anyone else, staff included). Under `…/study-pack/student/me`: `GET`, `PUT
sections/{sectionId}` (`{read}`), `PUT position`, `GET notes?moduleId=`, `PUT notes/{sectionId}` (blank removes); writes
120 per minute per person. With an approved pack (`GET …/document` `studyPack`), students get no segments and no
summary (`#segment-N` links open the reader); staff keep both. Font: Plus Jakarta Sans (variable, SIL OFL), bundled in
`apps/web/src/fonts/` and loaded with `next/font/local` (Phase 4; builds download nothing; Latin subset).

**Practice (Phase 3).** Routes `…/study/flashcards?module=m1`, `…/study/practice?module=m1&test=m1-pt1`,
`…/study/exam`, reached by the Read · Flashcards · Practice · Mock exam tabs of the top bar. All ungraded. Migration 0050
adds `study_pack_card_states` (box 1–5, due date, mistakes, last result; one row per reader, activity and card) and
`study_pack_attempts` (question ids, answers `{choice, flagged}`, deadline, score; at most one unfinished attempt per
reader, activity, kind, mode and test). Rules (`practice.ts`): a new card counts as box 1; "Got it" moves it up a box
(max 5), "Again" back to box 1 with a mistake; due again after 0, 1, 3, 7, 14 days; Due today = no state or due by
the server's clock; My mistakes = last answer "Again", or the term last answered wrong in a final practice/mock answer
and not "Got it" since (Phase 4; one attempt's wrong answer wins). Practice tests and the mock exam's practice mode check each
answer when given (then it is final); exam mode reveals nothing until the end, answers change and can be flagged, and
the server keeps the 60-minute deadline (30 s grace; an attempt read or answered later is finished as timed out; the
page finishes it at zero). Mock questions: modules take turns, each term once before any repeats, a fresh draw per
attempt; staff settings on the draft, reviewed like any edit (target `mockExam`: `questionCount` 1–100, default
min(40, bank); Phase 4: `timeLimitMinutes` 5–240, default 60; `passPercent` 1–100, default 65). Scores come from the server; unanswered = wrong; pass mark for the mock only. Module states in
`GET …/me` `modules`: Not started · Reading · Practising (a practice test finished) · Mastered (every section read and
a practice score ≥80 %). Under `…/student/me`: `GET flashcards?moduleId=`, `PUT flashcards/{cardId}`, `POST attempts`
(`{kind: practice, testId}` or `{kind: mock, mode}`, `restart`; resumes an open one; 30 per 10 min), `GET attempts`,
`GET attempts/{id}`, `PUT attempts/{id}/answers/{questionId}` (`{choice, flagged}`), `POST attempts/{id}/finish` (120 per
minute). Card states and attempts are the reader's own: never audited, never shown to anyone else.

**Home and insights (Phase 4).** `GET /courses/{id}/study-packs/me`: the caller's own summary of each approved pack they
may read (≤20, course order; module states, sections read, flashcards due, where to continue). It feeds the course
home's module overview (students: light banner without buttons, "2 / 7 modules mastered", Start/Continue) and the home
page's "What's next" (next live class = next course event, with Join once open; next deadline; flashcards due; module to
continue), above My courses cards with one action each, Coming up and Announcements (no Community panel). Staff banners
show three actions, the rest under "More". `GET …/study-pack/insights` (`progress.viewAll`; the staff view's
`permissions.insights`): per module, active students who started and mastered it, practised, the average best practice
score and the 5 most-missed questions with option counts (final answers only, no names). Polish: the white floating top
bar on every page; a quick check marks its section read; a key term asks the study assistant; practice shows "3/10
answered", letter circles and "See in the reader". Study pack routes send `Cache-Control: no-store`; progress writes
create the row before locking it (concurrent first writes no longer lose a read section).

## Quality gates (every phase)

typecheck · validate:openapi · contract:types (no diff) · db:check · build · full API suite · e2e. Tests: unit rules
(each cleaning rule, structure outline/headings/none, EN/ES terms, each MCQ gate, balanced positions, determinism
hash), API authorization for every endpoint and role, drafts invisible to students, no answers before answering, size
caps, rate limits; browser tests from Phase 2. Synthetic fixtures only.

## Phases (one PR each; start the next only after "Phase N merged, continue")

Throughout: EN/ES, phone-first, keyboard, `prefers-reduced-motion`; ~760 px column; cards reveal on scroll (fade + 8 px
rise, ~200 ms); navy only for primary buttons and the key takeaway on student pages.
1. **AP-STUDY-01 pipeline and staff review** — A–I, migration, contract, staff panel, review flow, this doc.
2. **AP-STUDY-02 student reader** — see "Reader".
3. **AP-STUDY-03 flashcards, practice, mock exam** — see "Practice".
4. **AP-STUDY-04 home, insights, polish** — see "Home and insights"; runbook and rehearsal (UC5) updated; EN/ES wording.
