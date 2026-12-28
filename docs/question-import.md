# Importing quiz questions from text or CSV (AP-QUIZ-02)

On a quiz's question bank, course editors (instructor, design team) and administrators can use **Import questions from
text or CSV**. Paste the questions or choose a `.txt` or `.csv` file, check the preview, then import. This sits next to
**Reuse questions from another quiz**, which copies another published quiz's questions; that import is unchanged.

- **Preview** reads every question and shows its correct answer, and every error with its line number. Nothing is
  saved.
- **Import** is all-or-nothing. If the file has any error, nothing is imported. If it has none, every question is added,
  in order, to the quiz's **draft**. Students only see the questions once the quiz is published again (or,
  with content review on, approved again). Until then they keep the current ones, and they never see answer keys.
- Like any question change, importing is blocked while the quiz is waiting for review. Preview still works then.

API: `POST /api/v1/courses/{id}/activities/{activityId}/questions/import-text` with
`{ "mode": "preview" | "apply", "format": "aiken" | "csv", "text": "…" }`, contract 0.51.0. Each import is audited as
`quiz.questions_imported` with counts only (no question text, no answers).

## Limits

| | |
| --- | --- |
| File | `.txt` or `.csv`, at most 1 MB. UTF-8 is read as UTF-8. Anything else is read as Windows-1252 (Excel's usual encoding), and a notice asks you to check the accents. |
| Questions per file | 200 |
| Questions per quiz | 100, counting the ones already in the quiz |
| Question text | 2000 characters |
| Options | 2–10 in Aiken, 2–6 in CSV (`option_a` … `option_f`); 500 characters each |
| Points | 1–100. Aiken questions are worth 1 point; in CSV the `points` column defaults to 1. |
| Types | Single answer, multiple answer (CSV only), true/false. There are no images, no feedback or explanation field, and no GIFT or QTI formats. |

## Aiken text

- The question comes first. It can span several lines.
- Then come 2 to 10 options, lettered in order and written `A.` or `A)`.
- Then the answer line, `ANSWER: B` or `RESPUESTA: B`. Case doesn't matter.
- Leave a blank line between questions.
- If the options are exactly *True* and *False*, or *Verdadero* and *Falso* (in either order), it becomes a true/false
  question. Every other question has a single correct answer.

English:

```text
What does an incident record capture?
Choose the best description.
A. The planned work for a release
B. An unplanned interruption and its impact
C. A supplier contract
ANSWER: B

A standard change is pre-authorized.
A. True
B. False
ANSWER: A
```

Español:

```text
¿Qué registra un incidente?
A) El trabajo planificado de una versión
B) Una interrupción no planificada y su impacto
C) Un contrato con un proveedor
RESPUESTA: B

Un cambio estándar está preautorizado.
A) Verdadero
B) Falso
RESPUESTA: A
```

## CSV

- Separate fields with commas or semicolons. Quote a field that contains the separator (`"A,C"`). Write a quote inside
  a field as two quotes (`""`).
- The first row is the header.

| Column | Required | Value |
| --- | --- | --- |
| `type` | yes | `single_choice`, `multiple_choice` or `true_false` |
| `question` | yes | The question text |
| `option_a` … `option_f` | for choice questions | At least two options; leave unused ones empty. Ignored for `true_false`. |
| `correct` | yes | One letter for `single_choice`; one or more letters separated by commas for `multiple_choice` (`A,C`); `true`, `false`, `verdadero` or `falso` for `true_false` |
| `points` | no | 1–100, default 1 |

Questions have no feedback field. A `feedback` column, or any other unknown column, is reported as an error instead of
being dropped silently.

English (comma):

```csv
type,question,option_a,option_b,option_c,correct,points
single_choice,Which practice restores service?,Incident management,Change enablement,,A,1
multiple_choice,Which are practices?,Incident management,Lunch,Problem management,"A,C",2
true_false,A standard change is pre-authorized.,,,,true,1
```

Español (semicolon, as saved by Excel with a Spanish locale):

```csv
type;question;option_a;option_b;option_c;correct;points
single_choice;¿Qué práctica restablece el servicio?;Gestión de incidentes;Habilitación del cambio;;A;1
multiple_choice;¿Cuáles son prácticas?;Gestión de incidentes;Almuerzo;Gestión de problemas;A,C;2
true_false;Un cambio estándar está preautorizado.;;;;verdadero;1
```

## Errors

Each error shows the line it is on. In CSV it also shows the column.

| Error | Meaning |
| --- | --- |
| Missing ANSWER | No `ANSWER:` / `RESPUESTA:` line after the options. Shown on the question's last line. |
| Answer is a letter with no option | For example `ANSWER: D` when the question has options A–C. |
| Too few or too many options | Fewer than 2, or more than 10 (Aiken) or 6 (CSV). |
| Options out of order | Options must be A, B, C… with no gaps. |
| Unexpected line | Text after the options that is not an option or an answer line. This is usually a missing blank line. |
| Invalid type, correct value or points | CSV only. |
| Unknown column, invalid header | CSV only. The header needs `type`, `question` and `correct`, each exactly once. |

## Converting an exam with a separate answer key

Many exams list the questions first and the answers at the end, for example "1. B, 2. A, 3. D". Aiken needs each
answer directly under its own question:

1. Copy the questions into a plain-text file. Use Notepad or TextEdit in plain-text mode, or save from Word as
   *Plain Text (.txt)*.
2. Remove each question's number ("1.", "2)") from the start of the question text. Keep the option letters.
3. After the last option of each question, add a line `ANSWER: <letter>` (or `RESPUESTA: <letter>`) with that
   question's letter from the answer key.
4. Leave one blank line between questions, then delete the separate answer key.
5. Paste the text or choose the file, and click **Preview**. Every question should show one ✓ on the right option.
   Fix any line the preview reports, then click **Import**.
6. **Publish** the quiz (with content review on, submit it for review). Students then see the questions.

In a spreadsheet, the CSV route is often quicker. Put the questions in one column, the options in `option_a` …, and
paste the answer key's letters into the `correct` column, one row per question.
