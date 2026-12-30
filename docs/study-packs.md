# Study packs (AP-STUDY)

Every uploaded PDF (and DOCX/PPTX where the structure allows) becomes an interactive course module: a clean reader,
key terms, flashcards, practice by module and a mock exam for the course. This is the condensed master spec; follow it in
every phase. CLAUDE.md applies in full (no subagents, no model calls, no GCP calls, no merge without Sagar).

## Non-negotiables

1. **Deterministic, rule-based.** No AI model, no external service, no network. Every sentence a student reads comes
   from the document, cleaned (whitespace, hyphenation, bullets, ligatures, quotes) but never paraphrased or invented,
   and every item keeps its source page. Only interface wording is ours (EN/ES labels and question frames such as
   "Which term matches this definition?"; the pack stores the question `kind`, the UI phrases the frame).
2. **Generator boundary.** `StudyPackGenerator` (`apps/api/src/study-packs/types.ts`) has one implementation,
   `rules-v1` (`generator.ts`). Each pack stores `generator` and `generatorVersion`; the JSON schema is
   generator-neutral (same pattern as `documents/summary.ts` and `tutor/provider.ts`). No model generator.
3. **Publishing (AP-REBUILD-01).** "Content review before students see it" (Administration › Course setup) is off by
   default: a pack that builds is published at once, with its document when that is uploaded as the module PDF, and staff
   with `content.edit` publish their later changes. A failed build never replaces a module that has study content. With the
   review on, a built pack is a draft: staff edit or exclude items, submit, and another person approves (`content.review`,
   no self-approval, a return needs a comment). Either way students see only the live (`approved`) revision; a new draft
   leaves it live until it is published or approved.
4. **Labels (EN/ES).** "Study pack — built from the document by fixed rules, no generative AI". Rewritten items: "edited by the course team". The study assistant keeps "Guided study assistant —
   rule-based, no generative AI".
5. **Answer keys.** Payloads sent to students never contain the correct option or the explanations; the server checks
   each answer and returns correctness plus explanations. Notes are visible only to their author (Phase 2).
6. **Public repo.** No third-party course content in the repo or its tests: synthetic fixtures only
   (`apps/api/test/helpers/study-pack-fixtures.ts`). Local real files go in gitignored `e2e/private/` (never committed).
7. Summary, study brief, tutor, quizzes, gradebook and progress keep working unchanged unless a phase says otherwise.
   TypeScript in `apps/api`, except the PDF reader (Python, inside the API image); no paid services.

## Pipeline (`apps/api/src/study-packs/`, pure functions, unit-tested)

- **A. Structure capture** (`documents/pdf.ts`, `ooxml.ts`): PDF outline (bookmarks, 3 levels) and per-line
  `[fontSize, fontId]` hints (pdf.js exposes no bold flag: a font other than the body font is the emphasis hint); DOCX
  heading styles; PPTX slide titles. Stored in `course_documents.structure` (migration 0048). Older documents have
  none: text-only fallbacks apply.
- **B. Clean** (`clean.ts`): headers/footers = the same line (digits ignored) in the top 2 or bottom 3 lines of ≥30 % of
  pages, except full sentences of more than 8 words; bare page numbers there; TOC pages (dot leaders); front matter =
  pages before the first chapter (outline or "Module/Chapter/Capítulo/Unidad…" heading) when it starts within the
  first 30 %; back matter = from a References/Bibliography/Index page after the middle to the next chapter; lines with
  URLs, emails, phone numbers, legal notices (©, ISBN, "… are trademarks of …", all rights reserved) or marketing
  ("Congratulations", "Visit…", second-person exclamations). Every removal is recorded (pages restorable; repeated
  lines once with a count). Language en/es by function words.
  **1.1.0 (AP-STUDY-05):** a line wrapped inside a paragraph is never dropped for what it contains (a ® or a web
  address in a sentence); only a line that is nothing but an address, or that starts a legal notice, goes. Back matter
  also covers "Additional Resources / Resources / References / Bibliography / Recursos adicionales" pages after the
  first chapter, short closing "Thanks / Thank you / Gracias…" and "Follow us / Síguenos…" pages (not "Thanks to…"), and
  pages of "Person Name : talk title" lines.
- **C. Structure** (`structure.ts`): modules from outline level 1 (≥2 chapters), else headings (numbering, larger
  font, emphasis, DOCX styles, slide titles, Title Case fallback), else one module named after the file. Sections are
  the next level. Caps: 20 modules, 15 sections per module (neighbours merged evenly, no text dropped). Wrapped lines
  joined, end-of-line hyphenation fixed, bullets (• ▪ – - *) and numbered items kept as list items.
  **1.1.0 text-only path** (documents extracted before AP-STUDY-01, no outline or font hints): a page whose whole
  text (headers, footers and page numbers aside) is a numbered title of ≤20 words, or "Chapter/Capítulo/Módulo/Unidad
  N", starts a module; its 2–3 wrapped lines are joined; chapter numbers must increase (at least two chapters), and
  pages before chapter 1 are front matter. When ≥30 % of pages end with a short title line (slides exported to PDF),
  that line is the page's section title. A heading is ≤10 words, has no trailing comma or connector, is not a sentence,
  and never continues the previous line (no terminal punctuation and a lowercase start, or a line ending with
  of/the/and/to/in/a/de/la/el/y). The same title on consecutive pages is one section; "Let's Recap!", "Recap",
  "Summary", "Resumen" and "En resumen" pages are not sections: their bullets feed the module's key points.
  **1.2.0 (AP-STUDY-06):** a slide title wrapped over the page's last two lines is joined (up to 16 words; "Issue
  No. 3:" is not a sentence break); a single word under a line left open ("Competitor?", "Learning") is never a
  heading; 4+ capitalised single words with no small word are a diagram label, not a heading; line-wrap hyphens join
  ("sub- disciplines" → "sub-disciplines", "General-" + "Purpose" → "General-Purpose").
- **D. Content** (`content.ts`): smart blocks only when clear — "Term: description" lists of 2–6 → cards, numbered
  1, 2, 3… → steps, "A vs B" + one paragraph each → comparison, pipe rows → table; else paragraphs. Reading cards ≤120
  words at block boundaries (long paragraphs split at sentences). Key takeaway + 5–8 key points per module, 2–4 per
  section (term-frequency ranking within the scope, repeated sentences penalised, never padded). Key terms from
  definition patterns (EN "X is/are a…", "refers to", "means", "is defined as", "X (ABC) is…"; ES "X es un/una…",
  "se define como", "se refiere a(l)", "consiste en", "significa"), glossary lines; term 1–6 words, definition 6–40;
  duplicates removed, glossary wins; examples from "For example / e.g. / Por ejemplo" within the next two sentences.
  Flashcards ≤30 per module: term, cloze, example, definition.
  **1.1.0:** adverbs between term and verb are dropped ("The cloud simply means…" → "Cloud"; also just, basically,
  actually, really, simplemente); new patterns: plural "X are <plural noun> that/which/who…", "can refer to",
  "involves", "indicates (that)", "is about", ES "puede referirse a", "implica"; reverse definitions "… is/are known
  as / called X", "a technique known as X", ES "se conoce como", "se denomina", "llamado X" (the definition is the
  text before the marker, or the previous sentence when that starts with a pronoun; "X or Y" keeps X). Rejected:
  "Name : talk title" lines and person names (2–3 capitalised words the document never writes in lowercase); labels
  ("Step 4", "Step n-3") and definitions that are mostly labels or colons; generic one-word terms (Result, Example,
  Goal, Answer, Idea, Option, Thing, Ejemplo, Resultado…); imperative bullet headings ("Define the goal: …");
  definitions that start with a pronoun or demonstrative, or only evaluate ("An important consideration…", "A major
  research topic…", "One of the oldest…"; a classifying "one of the outer bands that…" stays). Among several
  definitions of a term: the glossary, then a sentence that does not start with a pronoun, then the earliest.
  **1.2.0 (AP-STUDY-06):** acronyms "long form (ABC)", "ABC (long form)", "ABC stands for / which stands for …"
  and ES "… son las siglas de …" give the term ABC with the long form as its definition, only when ABC's letters are
  the initials of the long form's words (linking words such as of/from/de may be skipped; "IoT", "RLHF", "PLN");
  acronym questions use acronyms as wrong options and no cloze. More shapes: "X, also known as Y, …" (one term, both
  names), "X, known as Y", "refer to X as Y", "X, meaning Y", "X, which is a Y" / "X, que es un Y", and "A
  technology/technique/tool known as X <verb> …" (the rest of the sentence). "X is a <noun> of Y" may be 4–5 words;
  plural "X are <noun phrase> that …" works for multi-word and hyphenated terms. A definition is rejected for a
  pronoun only when its first word, as written, points back ("refers to this huge amount of data" is fine). Reverse
  definitions use the previous sentence only on the same page, when it is not a transition and does not address the
  reader ("To do this", "For example", "However", "So", "Then", "You…", "Let's…"), and when it is about the subject
  (a "This technique/type…" subject, or one whose noun it mentions); leading connectors ("However,", "Sin embargo,")
  are stripped. Rejected: titles of works (a reverse term of 4+ capitalised words), "X and Y" terms, superlative
  judgements ("The best-known example of…", "One of …'s most critical…"). A cloze is dropped (counted as
  `answer_in_prompt`) when the stem keeps the term's other name.
  Key points and takeaways never start with a pronoun or demonstrative that points back (They, These, This, It, That,
  Those, Ellos, Estos, Esto…), are never questions and (1.2.0) never transition lines ("In the next chapter…", "You
  now know…", "En el próximo capítulo…"). Module key points: the recap bullets first, then the definition
  sentences, then the best-ranked sentences; the takeaway is the first recap bullet, else the first definition
  sentence.
- **E. MCQ gates** (`questions.ts`): kinds `term_for_definition`, `definition_for_term`, `cloze`. Exactly 4 options,
  one correct, backed by a quoted sentence and page. Distractors: other terms (or definitions) of the module, else the
  pack; similar length; same form; never equal, substring, abbreviation or synonym (near-identical definition) of the
  answer; never named in the stem; (1.1.0) always the answer's kind, never a person's name or a label for a concept.
  No "all/none of the above", no NOT/EXCEPT. Rejections counted per gate:
  `too_few_distractors`, `answer_in_prompt`, `distractor_in_prompt`, `duplicate_option`, `negative_wording`,
  `length_mismatch`, `duplicate_question`. Correct positions balanced per block of four (seeded). Explanations for
  every option (correct: quote + page; wrong: that option's own definition). ≤36 questions per module. Quick check: one
  per section from that section. Practice tests: 10 + 10, else two halves ≥5, else one, else none (flags
  `few_questions`, `no_terms`, `one_practice_test`, `no_practice_test`); no question in both. Mock exam config:
  min(40, bank), 60 min, 65 %.
- **F. Determinism.** Seeded by the document SHA-256 (mulberry32); no clock. Same file + generator version → identical
  JSON (tested by hash; the AP-STUDY-05 slide-deck fixtures pin their pack hashes, updated on purpose with each rule
  change). Generator `rules-v1` **1.2.0** since AP-STUDY-06 (1.1.0: AP-STUDY-05); a stored pack keeps the version it
  was built with until staff click Rebuild. Stats per pack: pages kept/removed, lines removed, modules, sections, key points, terms,
  flashcards, questions, quick checks, practice tests, rejected per gate.
- **G. Schema.** `StudyPack` v1 in `packages/contract/openapi.yaml` (tag "Study packs", contract 0.52.0): modules →
  sections → reading cards → blocks; keyTerms; flashcards; questions; practiceTests; bankIds; mockExam; removed;
  stats. Items carry `excluded`/`edited`. Cap 2 MB (`too_large`).
- **H. Build trigger.** In the upload, after extraction and summary, in a worker (`build.ts`, 2 slots, 256 MB) with
  `min(STUDY_PACK_BUILD_TIMEOUT_SECONDS (20), upload budget left − 1.5 s)`. A failed or late build is stored as a
  `failed` revision (`no_text`, `no_content`, `too_large`, `timeout`, `error`); the upload never fails because of it.
  AP-STUDY-07A: only a section's **main study document** (`activities.study_main`, migration 0051, at most one per
  section) gets a pack; other documents are materials (the file only). Uploads choose with `mainStudyDocument` (default:
  main when the section has none); `POST …/document/main` switches it (the old pack stays stored, unseen; the new one
  gets a draft). Administration › Study packs (`GET /study-packs`, `POST /study-packs/batches`,
  `POST /study-packs/{activityId}/retry`) builds missing or outdated packs of existing courses a few per request.
  Students never get the extracted text on the document page; staff check against it in the study pack panel.
  AP-STUDY-07B: the course team adds its own key terms (with two flashcards each) and questions to a draft
  (`POST …/study-pack/terms`, `…/questions`, `…/questions/import` with the AP-QUIZ-02 Aiken/CSV parsers; four options and
  one correct answer), into a module or the mock-exam bank (`examBank`). They carry `origin: 'team'` ("added by the course
  team"), skip the generated-question gates, come first in practice tests (5 questions make one), and every rebuild
  keeps them (module number, else title, else `unplaced`, moved with `…/unplaced/{itemId}/move`). rules-v1 1.3.0 cleans
  "called/known as" definitions, names X's last noun phrase in "X, which is a Y", never reads "The reason why…" as a
  definition, treats "Let's…" lines as transitions, and drops proper nouns a module mentions only once (anecdotes).
  AP-REBUILD-01 C1, rules-v1 **1.6.0** (packs built before keep their version; Administration › Study packs marks them
  outdated, and the course page's **Rebuild study content** does a whole course in one click, `POST
  /courses/{id}/study-packs/rebuild`): bookmarks that only number slides are ignored; wrapped titles are joined and a piece
  of a title is never one; tiny modules are merged; certain ligature losses are repaired (EN/ES word list); page headers and
  footers are found when only their page number changes (`documents/running-lines.ts`); the tables of a PDF are found from
  the columns of its text (`documents/tables.ts`) and shown as tables, or one line per printed row when a table cannot be
  read reliably. A rebuild reads the tables of older uploads from the stored file. Terms of the course's other modules serve
  as wrong options when a document has few; at most a third of a test is about acronyms when others exist.
  AP-REBUILD-01 B, rules-v1 **1.7.0**: a module's PDF is read by the PDF reader (`docs/pdf-reader.md`: layout, tables and
  OCR of scanned pages), and A to C take its typed blocks instead of guessing them from lines. A reading in progress has
  no pack yet; a file that cannot be read well enough is a `failed` revision (`not_usable`, or `reading_failed`).
  The text before a module's first section title gets the module's title. A list, or paragraphs in a row, of
  "Name: definition" gives a key term each, however long it is.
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
| `POST study-pack/draft` | `content.edit` | opens a draft copy of the live revision to edit |
| `POST study-pack/publish` | `content.edit` | review off: the working revision goes live (409 `CONTENT_REVIEW_REQUIRED` while on) |
| `POST study-pack/submit` | `content.submit` | draft → submitted |
| `POST study-pack/review` | `content.review` | approve (not the submitter) or return (comment) |
| `GET study-pack/student` | readers of the document | approved outline; staff `?version=working` preview |
| `GET study-pack/student/modules/{moduleId}` | same | one module, no answer keys, excluded items left out |
| `POST study-pack/student/questions/{questionId}/check` | same | correctness + explanations; 120 per minute per person |

Audit actions: `study_pack.built`, `.regenerated`, `.edited`, `.submitted`, `.approved`, `.returned`, `.published` (ids, counts and
field names only; never document text).

**Presentation (AP-REBUILD-01 C1), the same for both course types.** One main document is one module, named after its
course section; its chapters are sections (`student-pack.ts`). The course home shows the current module (progress, time left,
next section) and the steps Content, Practice, Study assistant and Exam; `/courses/{id}/content`, `/practice` and `/exam` are
their pages. The reader has a module page (`…/study?module=m1`: sections, key takeaway) and a page per section: key points,
visual blocks, the full lesson (collapsible), a quick check and "Continue to …".
- **Visual blocks** (`visuals.ts`) are derived when a pack is read, only from what the document itself marks: a numbered list
  or "Step 1, 2, 3…" → a stepper; "A vs B" or a small table → comparison cards; a labelled example or case study → an example
  card. Nothing is shown without a source.
- **Weak key terms** (`weak-terms.ts`) are hidden from students and marked for staff: one everyday word that is not a topic of
  the document ("People", "Good"), or a text that is not a definition. Terms the course team added or edited always show.
- **Practice** asks 10 questions on a module (`{kind: practice, moduleId}`; the team's own questions first), and the **mock
  exam** draws on every module with questions, whichever document it is opened from. It names the modules it covers.
- **Study assistant:** "What is X?" about a key term answers with its definition and page, then at most one short passage.
- Practice, flashcards and the exam are not offered when a module or course has no material for them.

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
home's module overview in the section's card (AP-PROG-02; "2 / 7 modules mastered", Start/Continue) and the home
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
