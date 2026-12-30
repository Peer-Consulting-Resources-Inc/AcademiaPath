# Reading module PDFs (AP-REBUILD-01 Phase B)

A module's PDF is read by a Python program inside the API container. It turns the pages into structured JSON, which the
study pack is built from (`docs/study-packs.md`), and staff see how well it went on the module's card. No AI model, no
external service, no new cloud resource. DOCX, PPTX and PDFs that are not a module's study document keep their earlier path.

## How it works

1. **Read** (`apps/api/pdf-reader/read_pdf.py`): text, layout, fonts and tables with pdfplumber/pdfminer.six. Only a page
   without a usable text layer is rendered (pypdfium2) and read with Tesseract (English and Spanish), also when it was
   scanned sideways. Output: one JSON line per page with typed blocks. A gap of more than 0.13 of the type size starts a
   new word (`WORD_GAP`, also inside tables). A scanned page with nothing but logos, names or labels counts as a picture.
2. **Structure** (`src/documents/pdf-structure.ts`): headings and their levels, paragraphs, list items, tables, captions,
   examples and callouts with their page; reading order of two-column pages; running headers and footers, page numbers,
   contents pages, front and back matter are taken out. Small titles such as "Example: the empty shelf" are titles; text
   scanned from a page that is mostly logos or pictures, or too unsure to be a line of text, never is. The JSON has a version (`EXTRACTION_VERSION`); a higher one makes
   a rebuild read the file again. `DocumentStructurer` is the place where another structuring step could be plugged in
   later; the only one is `rules-v1`.
3. **Check** (`src/documents/pdf-quality.ts`): the quality report and its verdict.
4. **Build and publish** (`src/study-packs/reading.ts`), as the upload or rebuild asked for.

**In steps.** One request reads for about 10 seconds (at most 24 for a slow page), stores its pages and answers. The open
page asks again with `POST …/document/reading` until everything is read, and shows the progress. Nothing runs after a
response. Closing the page only pauses the reading: whoever of the course team opens the course next goes on with it. A
lease keeps two requests from reading the same pages; after three runs without progress the reading is given up, and
"Try again" starts it again. Up to 500 pages are read.

## The quality report

| Verdict | When | What happens |
| --- | --- | --- |
| Good | Everything was read | Published |
| Needs attention | Pages left out, over 25 % pictures, scanned words under 80 % confidence on average, over 2 % garbled text, no titles in 600 words or more, or more than 500 pages | Published without the pages left out, which are listed |
| Not usable | The file does not open, no readable text, fewer than half of the pages readable, or fewer than 25 words | Nothing is published, and an earlier PDF of the module stays. Staff see why and can upload a better file |

A scanned page under 60 % confidence is left out. Pictures without text are listed, but do not count against the file.
With "Content review before students see it" on, a pack is a draft, as for every upload.

## Safety

The program runs with an empty environment, gets the file on standard input and never executes anything in it. Before it
opens the file it gives up what it does not need: 512 MB of memory, no network, no writing, and no reading outside its own
program files (seccomp and Landlock). Where the kernel lacks one of them, a weaker check inside Python remains (no sockets,
no writing); the API logs which is active when it starts ("The PDF reader is
ready"). It is killed when it runs over its time. One PDF is read at a time per instance.

## Installation

- **Image:** the `pdf-reader` stage of the `Dockerfile` runs `apps/api/pdf-reader/install.sh`. The API does not start in
  production without it.
- **Development:** `bash apps/api/pdf-reader/install.sh` (Python 3.11 to 3.13; needs a C++ compiler, autoconf, automake,
  libtool and pkg-config, or `TESSERACT_BIN` to use an installed Tesseract). Without it the API reads PDFs as before.
- `PDF_READER_DIR` and `PDF_READER_PYTHON` point to another folder or Python.
- **Tests** need it: `test/documents/pdf-reader.test.ts`, `reading-api.test.ts`, two study pack tests and
  `e2e/module-pdf-quality.test.ts`. Their PDFs are made in the tests.

Every download is pinned to a version and a SHA-256. Licences: pdfplumber, pdfminer.six (MIT), pypdfium2 (Apache-2.0 or
BSD-3-Clause), Pillow (MIT-CMU), Tesseract and its data (Apache-2.0), Leptonica (BSD). Tesseract is built from source because the
packaged builds bring in a GPL library through TIFF. Do not add a GPL or AGPL library (for example PyMuPDF). The base
image's own system packages (Debian) have their own licences, as before.

## Measured (December 2026, the API image with 1 CPU and 1 GiB)

| 200 pages | File | Time | Requests | Longest request | Peak memory |
| --- | --- | --- | --- | --- | --- |
| Typed | 0.7 MB | 11 s | 1 | 10.8 s | 162 MB |
| Scanned, 150 dpi | 43 MB | 3 min 23 s | 21 | 10.5 s | 338 MB |

Memory is the whole container's (idle: about 80 MB). The upload limit is unchanged (20 MB in
the cloud, `DOCUMENT_MAX_UPLOAD_MB`), so a scan as large as the second one has to be split or saved at a lower resolution. The API image grew from 124 MB to 169 MB compressed (531 MB to 676 MB
unpacked). Building Tesseract adds one to three minutes to a deployment.
