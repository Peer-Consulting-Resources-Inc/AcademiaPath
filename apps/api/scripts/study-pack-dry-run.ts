/**
 * AP-STUDY-01 study pack dry run: extracts a local PDF, DOCX or PPTX and builds its study pack with the `rules-v1`
 * generator, exactly as an upload would, then prints the quality stats, timings and a few samples and writes the pack
 * JSON to a gitignored folder (apps/api/.study-pack-dry-run/ by default).
 *
 *   pnpm --filter api study-pack:dry-run <file.pdf> [more files…]
 *   pnpm --filter api study-pack:dry-run --out <dir> <file.pdf>
 *
 * Local and read-only: no database, no network, nothing uploaded. Relative paths are resolved from the directory the
 * command was started in. Exit codes: 0 every pack was built, 1 a file could not be extracted or built, 2 usage error.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { extractDocument } from '../src/documents/extract.js';
import { formatFromFileName } from '../src/documents/formats.js';
import { buildStudyPack, StudyPackBuildError } from '../src/study-packs/generator.js';
import type { StudyPack } from '../src/study-packs/types.js';

const USAGE = 'Usage: pnpm --filter api study-pack:dry-run [--out <dir>] <file.pdf|.docx|.pptx> [more files…]';
const DEFAULT_OUT = fileURLToPath(new URL('../.study-pack-dry-run/', import.meta.url));
const LETTERS = ['A', 'B', 'C', 'D'];

function report(name: string, pack: StudyPack, timings: { extractMs: number; buildMs: number }, bytes: number): string {
  const { stats } = pack;
  const lines = [
    `== ${name}`,
    `generator ${pack.generator} ${pack.generatorVersion} · language ${pack.language} · modules from ${pack.structureSource}`,
    `extraction ${timings.extractMs} ms · build ${timings.buildMs} ms · pack ${(bytes / 1024).toFixed(1)} KB`,
    `pages: ${stats.segments} with text, ${stats.pagesKept} kept, ${stats.pagesRemoved} removed · lines removed: ${stats.linesRemoved}`,
    `modules ${stats.modules} · sections ${stats.sections} · key points ${stats.keyPoints} · terms ${stats.terms} · flashcards ${stats.flashcards}`,
    `questions ${stats.questions} · quick checks ${stats.quickChecks} · practice tests ${stats.practiceTests} · mock exam ${pack.mockExam.questionCount}/${pack.mockExam.bankSize}`,
    `rejected by gate: ${Object.entries(stats.rejected).map(([gate, count]) => `${gate} ${count}`).join(', ')}`,
  ];
  for (const module of pack.modules) {
    lines.push(`  ${module.id} "${module.title}" · ${module.sections.length} sections · ${module.keyTerms.length} terms · ${module.questions.length} questions · tests ${module.practiceTests.map((test) => test.questionIds.length).join('+') || '-'}${module.flags.length ? ` · flags ${module.flags.join(', ')}` : ''}`);
  }
  const removedPages = pack.removed.filter((entry) => entry.scope === 'page');
  if (removedPages.length) lines.push(`removed pages: ${removedPages.map((entry) => `${entry.source.label} (${entry.reason})`).join(', ')}`);
  const cards = pack.modules.flatMap((module) => module.flashcards).slice(0, 5);
  if (cards.length) lines.push('sample flashcards:', ...cards.map((card) => `  [${card.kind}] ${card.front}  →  ${card.back}  (${card.source?.label ?? '—'})`));
  const questions = pack.modules.flatMap((module) => module.questions).slice(0, 3);
  for (const question of questions) {
    lines.push(`sample question [${question.kind}] ${question.prompt}`);
    question.options.forEach((option, index) => {
      const explanation = question.explanations[index]!;
      lines.push(`  ${LETTERS[index]}${index === question.correct ? '*' : ' '} ${option}`, `      ${explanation.term ?? ''}: ${explanation.quote} (${explanation.source?.label ?? '—'})`);
    });
  }
  return lines.join('\n');
}

async function main(argv: string[]): Promise<number> {
  let out = DEFAULT_OUT;
  const files: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--out') out = resolve(process.env.INIT_CWD ?? process.cwd(), argv[++index] ?? '');
    else if (argv[index] === '--help' || argv[index] === '-h') {
      console.log(USAGE);
      return 0;
    } else files.push(argv[index]!);
  }
  if (!files.length) {
    console.error(USAGE);
    return 2;
  }
  await mkdir(out, { recursive: true });
  let failed = false;
  for (const file of files) {
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
    const format = formatFromFileName(path);
    if (!format) {
      console.error(`${file}: only .pdf, .docx and .pptx files are supported`);
      failed = true;
      continue;
    }
    const bytes = await readFile(path);
    let started = performance.now();
    const extraction = await extractDocument(new Uint8Array(bytes), format);
    const extractMs = Math.round(performance.now() - started);
    if (!extraction.ok) {
      console.error(`${file}: extraction failed (${extraction.code}): ${extraction.message}`);
      failed = true;
      continue;
    }
    started = performance.now();
    try {
      const built = buildStudyPack({
        title: basename(path, extname(path)),
        segments: extraction.segments,
        format: extraction.format,
        structure: extraction.structure ?? null,
        restoredPages: [],
        seed: createHash('sha256').update(bytes).digest('hex'),
      });
      const buildMs = Math.round(performance.now() - started);
      const target = join(out, `${basename(path, extname(path))}.study-pack.json`);
      await writeFile(target, `${JSON.stringify(built.pack, null, 2)}\n`);
      console.log(report(basename(path), built.pack, { extractMs, buildMs }, built.bytes));
      console.log(`json: ${target} (sha256 ${built.sha256.slice(0, 16)}…)\n`);
    } catch (error) {
      failed = true;
      console.error(`${file}: ${error instanceof StudyPackBuildError ? `${error.code}: ${error.message}` : 'the study pack could not be built'}`);
    }
  }
  return failed ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));
