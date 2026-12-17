/**
 * AP-STUDY-01 synthetic fixtures (no binary or third-party content in the repository): a small PDF writer with font
 * sizes, bold lines and an outline (bookmarks), and a deterministic synthetic handbook about an invented subject
 * ("lighthouse operations") with the noise real course PDFs carry: a cover and front matter (copyright, ISBN,
 * contact details), a table of contents with dot leaders, running headers and footers, page numbers, hyphenated line
 * breaks, marketing lines, glossaries, numbered steps, comparisons, and back matter (references, index).
 */
import { deflateSync } from 'node:zlib';

const latin1 = (value: string) => Buffer.from(value, 'latin1');

/** PDF string literal in WinAnsi (Latin-1) with escapes, so Spanish accents survive. */
function pdfString(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (char === '(' || char === ')' || char === '\\') out += `\\${char}`;
    else if (code < 32 || code > 126) out += `\\${(code & 0xff).toString(8).padStart(3, '0')}`;
    else out += char;
  }
  return `(${out})`;
}

export type StyledLine = string | { text: string; size?: number; bold?: boolean };
export type OutlineEntry = { title: string; page: number; children?: OutlineEntry[] };

/**
 * One page per entry; each line drawn with Helvetica (or Helvetica-Bold) at its own size, top to bottom. `outline`
 * adds PDF bookmarks (page numbers are 1-based).
 */
export function makeStructuredPdf(pages: StyledLine[][], options: { outline?: OutlineEntry[]; compress?: boolean } = {}): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer) => objects.push(body) - 1 + 1;
  const catalog = add(Buffer.alloc(0));
  const pagesId = add(Buffer.alloc(0));
  const regular = add(latin1('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  const bold = add(latin1('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
  const pageIds: number[] = [];
  for (const lines of pages) {
    let y = 760;
    const ops: string[] = [];
    for (const raw of lines) {
      const line = typeof raw === 'string' ? { text: raw } : raw;
      const size = line.size ?? 11;
      ops.push(`BT /${line.bold ? 'F2' : 'F1'} ${size} Tf 72 ${y} Td ${pdfString(line.text)} Tj ET`);
      y -= Math.round(size * 1.45);
    }
    const raw = latin1(ops.length ? ops.join('\n') : '0 0 1 rg 100 100 200 200 re f');
    const data = options.compress ? deflateSync(raw) : raw;
    const content = add(Buffer.concat([latin1(`<< /Length ${data.length}${options.compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`), data, latin1('\nendstream')]));
    pageIds.push(add(latin1(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 1400 792] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`)));
  }
  let outlineRef = '';
  if (options.outline?.length) {
    const root = add(Buffer.alloc(0));
    const build = (entries: OutlineEntry[], parent: number): number[] => {
      const ids = entries.map(() => add(Buffer.alloc(0)));
      entries.forEach((entry, index) => {
        const children = entry.children?.length ? build(entry.children, ids[index]!) : [];
        const page = pageIds[Math.min(pageIds.length, Math.max(1, entry.page)) - 1]!;
        const fields = [
          `/Title ${pdfString(entry.title)}`,
          `/Parent ${parent} 0 R`,
          `/Dest [${page} 0 R /XYZ 0 792 0]`,
          index > 0 ? `/Prev ${ids[index - 1]} 0 R` : '',
          index < ids.length - 1 ? `/Next ${ids[index + 1]} 0 R` : '',
          children.length ? `/First ${children[0]} 0 R /Last ${children[children.length - 1]} 0 R /Count ${children.length}` : '',
        ];
        objects[ids[index]! - 1] = latin1(`<< ${fields.filter(Boolean).join(' ')} >>`);
      });
      return ids;
    };
    const top = build(options.outline, root);
    objects[root - 1] = latin1(`<< /Type /Outlines /First ${top[0]} 0 R /Last ${top[top.length - 1]} 0 R /Count ${top.length} >>`);
    outlineRef = ` /Outlines ${root} 0 R`;
  }
  objects[catalog - 1] = latin1(`<< /Type /Catalog /Pages ${pagesId} 0 R${outlineRef} >>`);
  objects[pagesId - 1] = latin1(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);

  const chunks: Buffer[] = [latin1('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const chunk = Buffer.concat([latin1(`${index + 1} 0 obj\n`), body, latin1('\nendobj\n')]);
    chunks.push(chunk);
    offset += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((value) => `${String(value).padStart(10, '0')} 00000 n \n`)].join('');
  chunks.push(latin1(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------------------------------------------
// The synthetic handbook

/** Invented terms of the synthetic subject (eight per module), with definitions; examples are generated per term. */
const TOPICS = [
  {
    title: 'Foundations of lighthouse operations',
    terms: [
      ['Beacon schedule', 'the published plan that states when each light is lit and how long it stays on'],
      ['Lamp room', 'the enclosed space at the top of the tower where the light and its lens are kept'],
      ['Keeper log', 'the daily written record of weather, visibility, fuel use and every maintenance task'],
      ['Range light', 'a pair of lights that guide a vessel along a safe channel when they are seen in line'],
      ['Fog signal', 'a sound device that warns vessels when visibility is too low to see the light'],
      ['Light character', 'the pattern of flashes and dark periods that identifies one lighthouse at night'],
      ['Tide table', 'the printed list of the times and heights of high and low water for each day'],
      ['Watch rota', 'the timetable that shows which keeper is on duty during each part of the night'],
    ],
  },
  {
    title: 'Maintaining the optical system',
    terms: [
      ['Fresnel lens', 'a lens made of concentric glass rings that bends light into a narrow horizontal beam'],
      ['Clockwork drive', 'the weighted mechanism that turns the lens at a constant speed during the night'],
      ['Mantle', 'the small woven sleeve that glows brightly when heated by the burner flame'],
      ['Lens cleaning cycle', 'the routine in which every prism is wiped, inspected and polished before dusk'],
      ['Burner assembly', 'the set of parts that mixes fuel and air and holds the flame at the focal point'],
      ['Rotation period', 'the time the lens takes to complete one full turn around its vertical axis'],
      ['Focal plane', 'the level inside the lens where the flame must sit to give the brightest beam'],
      ['Prism ring', 'one of the outer glass bands that catches stray light and sends it toward the sea'],
    ],
  },
  {
    title: 'Safety and emergency response',
    terms: [
      ['Incident report', 'a written account of any event that interrupted the light or endangered a person'],
      ['Relief keeper', 'a trained person who takes over the station when the regular keeper is absent'],
      ['Storm protocol', 'the agreed list of actions that keepers follow when gale warnings are issued'],
      ['Distress flare', 'a bright pyrotechnic signal fired to show that a vessel or station needs help'],
      ['Evacuation route', 'the planned path that takes every person safely from the tower to the shore'],
      ['Weather station', 'the set of instruments that measures wind, pressure, rain and air temperature'],
      ['First aid kit', 'the sealed box of dressings and medicines kept on every floor of the tower'],
      ['Radio check', 'the short call made at fixed hours to confirm that the station can reach the coast office'],
    ],
  },
  {
    title: 'Records, audits and improvement',
    terms: [
      ['Station audit', 'a scheduled review that checks whether the station follows every written procedure'],
      ['Fuel ledger', 'the account that lists each delivery of fuel and the amount burned every night'],
      ['Improvement proposal', 'a short written suggestion that explains how a routine could be done better'],
      ['Inspection visit', 'an announced visit in which an inspector checks the tower, the light and the records'],
      ['Maintenance backlog', 'the list of repairs that have been reported but not yet completed'],
      ['Visibility report', 'a summary of how far the light could be seen on each night of the month'],
      ['Handover note', 'the message a departing keeper leaves so that the next keeper knows what is pending'],
      ['Annual review', 'the yearly meeting in which the district office sets the priorities for each station'],
    ],
  },
] as const;

const FILLER = [
  'Keepers compare the readings with the previous night before they change any setting on the station.',
  'Every change to the routine is written down so that the next keeper can continue the work without guessing.',
  'The district office reviews these records every quarter and shares the lessons with all stations along the coast.',
  'Small problems are fixed the same day whenever the weather allows a safe climb to the top of the tower.',
  'Clear routines reduce the chance that a light goes dark during the busiest hours of coastal traffic.',
  'Visitors are welcome during the day but they never enter the lamp room without the keeper present.',
  'Spare parts are stored in dry boxes on the lowest floor so that they stay clean and easy to find.',
  'Training sessions are held each spring so that new staff learn the station procedures before the winter storms.',
];

const HEADER = 'Synthetic Handbook of Lighthouse Operations';
const FOOTER = 'Training edition for testing only';

/** A deterministic pseudo-random sequence (mulberry32) so the fixture is the same on every run. */
function sequence(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The synthetic handbook: `pageCount` pages (at least 24), four modules with numbered sections, every page with the
 * running header and footer and a page number. Returns the PDF and the expected structure for tests.
 */
export function syntheticHandbook(options: { pageCount?: number; outline?: boolean; seed?: number } = {}) {
  const pageCount = Math.max(24, options.pageCount ?? 200);
  const random = sequence(options.seed ?? 42);
  const pages: StyledLine[][] = [];
  const outline: OutlineEntry[] = [];
  const page = (lines: StyledLine[]) => pages.push([{ text: HEADER, size: 9 }, ...lines, { text: FOOTER, size: 9 }, { text: String(pages.length + 1), size: 9 }]);

  // Front matter: cover, copyright and contact page, a "who is" page, then two table-of-contents pages.
  pages.push([{ text: 'Synthetic Handbook of Lighthouse Operations', size: 24, bold: true }, { text: 'Training edition', size: 14 }, 'Your study guide is ready!']);
  pages.push([
    'Copyright 2026 Example Training Press. All rights reserved.',
    'ISBN 978-0-00-000000-0',
    'Lighthouse Operations is a trademark of Example Training Press.',
    'Contact: training@example.org or +1 555 0100',
    'Visit https://example.org/handbook for updates.',
  ]);
  pages.push([{ text: 'Who is this handbook for?', size: 16, bold: true }, 'Congratulations on starting your training!', 'This edition was written for new keepers and their supervisors.']);
  const tocLines: StyledLine[] = [{ text: 'Table of Contents', size: 16, bold: true }];
  TOPICS.forEach((topic, m) => {
    tocLines.push(`${m + 1} ${topic.title} .................................... ${10 + m * 40}`);
    for (let s = 1; s <= 3; s += 1) tocLines.push(`${m + 1}.${s} Section ${s} of module ${m + 1} ........................ ${11 + m * 40 + s}`);
  });
  pages.push(tocLines.slice(0, 9));
  pages.push(tocLines.slice(9));

  const bodyPages = pageCount - pages.length - 2;
  const perModule = Math.floor(bodyPages / TOPICS.length);
  TOPICS.forEach((topic, m) => {
    const moduleNumber = m + 1;
    const start = pages.length + 1;
    const children: OutlineEntry[] = [];
    let budget = perModule;
    const sectionTitles = ['Key concepts', 'Daily routine', topic.title.startsWith('Records') ? 'Glossary' : 'Comparing methods'];
    sectionTitles.forEach((sectionTitle, s) => {
      const sectionNumber = `${moduleNumber}.${s + 1}`;
      const sectionPages = s === sectionTitles.length - 1 ? budget : Math.max(1, Math.floor(perModule / sectionTitles.length));
      budget -= sectionPages;
      children.push({ title: `${sectionNumber} ${sectionTitle}`, page: pages.length + 1 });
      for (let p = 0; p < sectionPages; p += 1) {
        const lines: StyledLine[] = [];
        if (s === 0 && p === 0) lines.push({ text: `Module ${moduleNumber}: ${topic.title}`, size: 20, bold: true });
        if (p === 0) lines.push({ text: `${sectionNumber} ${sectionTitle}`, size: 14, bold: true });
        if (sectionTitle === 'Key concepts' && p === 0) {
          for (const [term, definition] of topic.terms.slice(0, 6)) {
            lines.push(`A ${term.toLowerCase()} is ${definition}.`);
            lines.push(`For example, the keeper checks the ${term.toLowerCase()} before every shift and notes any change.`);
          }
        } else if (sectionTitle === 'Daily routine' && p === 0) {
          lines.push('Follow these steps at the start of every night shift:');
          lines.push('1. Check the fuel level and record it in the keeper log.');
          lines.push('2. Clean the lens and inspect every prism for cracks.');
          lines.push('3. Wind the clockwork drive and test the rotation period.');
          lines.push('4. Light the burner and confirm the light character from the gallery.');
        } else if (sectionTitle === 'Glossary' && p === 0) {
          for (const [term, definition] of topic.terms) lines.push(`${term}: ${definition.charAt(0).toUpperCase()}${definition.slice(1)}.`);
        } else if (sectionTitle === 'Comparing methods' && p === 0) {
          const [a, b] = topic.terms.slice(6, 8);
          lines.push(`${a![0]} vs ${b![0]}`);
          lines.push(`The ${a![0].toLowerCase()} is ${a![1]}.`);
          lines.push(`The ${b![0].toLowerCase()} is ${b![1]}.`);
        }
        // Body paragraphs: wrapped lines, one word hyphenated across a line break, and a term mentioned again.
        const [term, definition] = topic.terms[Math.floor(random() * topic.terms.length)]!;
        lines.push(`In practice, the ${term.toLowerCase()} matters because ${definition.split(' ').slice(0, 6).join(' ')}`);
        lines.push(`and keepers rely on it every night. The proce-`);
        lines.push('dure is reviewed whenever the district office changes its guidance.');
        const count = 4 + Math.floor(random() * 4);
        for (let i = 0; i < count; i += 1) lines.push(FILLER[Math.floor(random() * FILLER.length)]!);
        page(lines);
      }
    });
    outline.push({ title: `Module ${moduleNumber}: ${topic.title}`, page: start, children });
  });
  // Back matter: references and an index.
  page([{ text: 'References', size: 16, bold: true }, 'Example Training Press (2025). Station procedures, second edition.', 'Coastal Office (2024). Annual visibility statistics.']);
  page([{ text: 'Index', size: 16, bold: true }, 'Beacon schedule, 12, 18', 'Fresnel lens, 52, 60', 'Station audit, 131, 140']);
  while (pages.length < pageCount) page([...FILLER.slice(0, 3)]);
  const pdf = makeStructuredPdf(pages.slice(0, pageCount), options.outline === false ? {} : { outline });
  return { pdf, pageCount: Math.min(pages.length, pageCount), modules: TOPICS.map((topic) => topic.title), terms: TOPICS.flatMap((topic) => topic.terms.map(([term]) => term)) };
}

// ---------------------------------------------------------------------------------------------------------------
// AP-STUDY-05: text-only "slide-deck manuals" (no outline, no font hints), as documents uploaded before AP-STUDY-01
// are built. Invented subject and wording; they reproduce the layout patterns of real slide-deck manuals: front matter
// (publisher profile with ® lines and wrapped sentences, affiliations, badge benefits, course promos), numbered chapter
// title pages wrapped over two lines, slide pages whose title is the last line, the same title on consecutive pages,
// recap pages, "known as / called" sentences, "Step 1:" labels, imperative bullet headings, a resources page of
// "Name : talk title" lines, and closing "Thanks" and "Follow us" pages.

type ManualPage = { lines: string[]; title?: string; noise?: boolean };

function manualSegments(pages: ManualPage[], footer: string) {
  return pages.map((page, index) => ({
    index,
    kind: 'page' as const,
    label: `Page ${index + 1}`,
    text: [...page.lines, ...(page.title ? [page.title] : []), ...(page.noise === false ? [] : [footer, String(index + 1)])].join('\n'),
  }));
}

const EN_MANUAL: ManualPage[] = [
  // 1–4: front matter.
  {
    noise: false,
    lines: [
      'About the Publisher',
      'Northwind Learning® is an independent training publisher that is currently located in Sunrise,',
      'Florida. It designs short practical courses for adult learners and',
      'publishes the DataPath® series in twelve languages.',
      '© 2026 Northwind Learning. All rights reserved.',
      'www.northwind-learning.example',
    ],
  },
  {
    noise: false,
    lines: [
      'Affiliations',
      'Northwind Learning is a member of the Open Training Alliance® and a',
      'registered partner of the Example Skills Network.',
      'DataPath® and Northwind® are trademarks of Northwind Learning.',
    ],
  },
  {
    noise: false,
    lines: [
      'Your Digital Badge',
      '• Recognition: Show employers a verified record of your new skills.',
      '• Portability: Add the badge to any online profile in a single step.',
      '• Validity: The badge never expires and anyone can check it at any time.',
      'Earn your certificate and stand out from other candidates!',
    ],
  },
  {
    noise: false,
    lines: [
      'Course Objectives',
      'By the end of this course you will be able to:',
      '• Describe how organisations use data in everyday decisions.',
      '• Prepare a dataset so that it is ready for analysis.',
      '• Choose the next step in your own learning path.',
      'Enrol in the Advanced Data Program today and save 20%!',
    ],
  },
  // 5–17: chapter 1.
  { lines: ['1. Recognise Everyday Uses of', 'Data Analysis'] },
  {
    title: 'What is Data Analysis?',
    lines: [
      'Data analysis simply means examining facts and figures to answer a clear question.',
      'Shops study their sales records to decide which products to order each week.',
      'Hospitals review waiting times so that they can plan staff rotas more fairly.',
    ],
  },
  {
    title: 'What is Data Analysis?',
    lines: ['Analysts usually start with a question and then look for the data that can answer it.', 'Good questions are specific, measurable and linked to a real decision.'],
  },
  {
    title: 'Why are they important?',
    lines: [
      'They help managers decide where to spend money and time.',
      'These insights also reveal problems early, before they become expensive to fix.',
      'Organisations that use data well make faster and more consistent decisions.',
    ],
  },
  {
    title: 'Why are they important?',
    lines: ['It also builds trust, because every decision can be traced back to the evidence.', 'Teams that share their figures openly tend to agree on priorities more quickly.'],
  },
  {
    title: 'Data in Daily Life',
    lines: [
      'A survey is a set of questions that collects the same facts from many people.',
      'Weather services combine readings from thousands of stations to forecast the next day.',
      'Streaming services suggest new shows based on what similar viewers watched.',
    ],
  },
  {
    title: 'Types of Data',
    lines: [
      'Numerical data is a kind of data that can be counted or measured with numbers.',
      'Categorical data is a kind of data that sorts each record into a named group.',
      'Most real projects combine both kinds of data in the same table.',
    ],
  },
  {
    title: 'Reading a Chart',
    lines: [
      'A bar chart is a chart that compares values with bars of different lengths.',
      'A line chart is a chart that shows how one value changes over time.',
      'Readers should always check the scale before they compare two charts.',
    ],
  },
  {
    title: 'Open Data Services',
    lines: [
      'Northwind Learning® runs a public data lab that is currently located in Sunrise,',
      'Florida. The lab publishes practice datasets for every chapter of this course.',
      'The CityFlow® traffic service collects readings from every junction in the city and',
      'publishes them at https://cityflow.example/open-data every five minutes for anyone to use.',
      'https://northwind-learning.example/datasets',
    ],
  },
  {
    title: 'A Short History of Open Data',
    lines: [
      'The national open data scheme was first proposed by the',
      'Northland Ministry of Education in 2013. Three years',
      'later, most schools in the country shared their results in one portal.',
      'Elena Ruiz is a researcher who designed the first version of that portal.',
      'Speech recognition is one of the oldest uses of pattern matching in computing.',
    ],
  },
  {
    title: 'The Analysis Cycle',
    lines: [
      'Step 1: Ask a clear question about a real decision.',
      'Step 2: Collect the data that can answer the question.',
      'Step 3: Analyse the data and share what you found.',
      'Step n-3: Compare the result with the previous cycle.',
    ],
  },
  {
    title: 'Key Ideas',
    lines: [
      'A dashboard is a screen that shows the most important figures of a team at a glance.',
      'Analysts sometimes combine several small samples into one larger sample.',
      'This technique is known as data pooling.',
      'Result: The answer that the analysis gives to the original question.',
      'Example: A shop that counts its visitors every hour of the day.',
      'Accuracy: This shows how often a model gives the right answer.',
    ],
  },
  {
    title: "Let's Recap!",
    lines: [
      '• Data analysis turns raw facts into answers that support real decisions.',
      '• Clear questions make every later step of an analysis easier.',
      '• Dashboards help a team follow the figures that matter most.',
    ],
  },
  // 18–28: chapter 2.
  { lines: ['2. Prepare and Clean Your Data Before', 'Building a Model'] },
  {
    title: 'Six Steps of a Data Project',
    lines: [
      '• Define the goal: Write down the decision that the analysis must support.',
      '• Collect the data: Gather records from every system that holds relevant facts.',
      '• Clean the data: Remove duplicates and fix values that were typed wrongly.',
      '• Explore the data: Plot each column to spot gaps, outliers and odd patterns.',
    ],
  },
  {
    title: 'Cleaning the Data',
    lines: [
      'The process of checking records for errors and gaps before analysis is called data cleaning.',
      'Some teams fill missing values with statistical tools known as statistical imputation.',
      'Data quality is an important consideration in every project that relies on records.',
    ],
  },
  {
    title: 'Missing Values',
    lines: [
      'A missing value is an empty cell where a measurement or an answer should be.',
      'Analysts record how many values are missing in each column before they decide what to do.',
      'Deleting rows with gaps is simple, but it can remove important records.',
    ],
  },
  {
    title: 'Duplicates',
    lines: [
      'A duplicate record is a row that describes the same thing as another row.',
      'Duplicates often appear when two systems are merged without a shared identifier.',
      'Removing them early keeps every later count accurate.',
    ],
  },
  {
    title: 'Exploring the Data',
    lines: [
      'Analysts first look at each column to see its range, its gaps and its unusual values.',
      'This examination is called data exploration or data mining.',
      'Outliers are values that lie far away from most of the other values in a dataset.',
    ],
  },
  {
    title: 'Preparing Training Data',
    lines: [
      'Data labelling can refer to adding the correct answer to each example in a training set.',
      'Feature selection involves choosing the columns that help a model the most.',
      'Developers adapt a general model to one narrow task with a technique known as fine-tuning.',
    ],
  },
  {
    title: 'Splitting the Data',
    lines: ['A training set is the portion of the data that a model learns from.', 'A test set is a portion of the data that is used only once, at the very end.'],
  },
  {
    title: 'Checking the Model',
    lines: [
      'Model evaluation is about checking how well a trained model works on data it has never seen.',
      'A high error rate indicates that the model often gives wrong answers on new data.',
      'Image recognition is a major research topic in many computer science departments.',
    ],
  },
  {
    title: 'Checking the Model',
    lines: [
      'A validation set is a portion of the data that is kept aside to test the model during training.',
      'Teams compare the results on the validation set before they decide to release a model.',
    ],
  },
  {
    title: 'Recap',
    lines: [
      '• Clean data is the foundation of every reliable model.',
      '• Exploration reveals gaps and outliers before they cause wrong answers.',
      '• A model is only ready when it performs well on data it has never seen.',
    ],
  },
  // 29–36: chapter 3.
  { lines: ['3. Take it Further: Keep Learning About', 'Data Analysis'] },
  {
    title: 'Working with Data Responsibly',
    lines: [
      'A dataset is a collection of related records that are stored and analysed together.',
      'Bias in data means that some groups are counted far more often than others.',
      'Privacy protection is the practice of keeping personal details safe from people who should not see them.',
    ],
  },
  {
    title: 'Working with Data Responsibly',
    lines: ['Anonymisation is the removal of names and other details that could identify a person.', 'They should be applied before a dataset is shared outside the team.'],
  },
  {
    title: 'Building Your Skills',
    lines: [
      'A portfolio is a small collection of projects that shows what an analyst can do.',
      'A mentor is an experienced colleague who reviews your work and suggests next steps.',
      "Online communities are groups of learners who answer each other's questions.",
    ],
  },
  {
    title: 'Building Your Skills',
    lines: ['These habits help new analysts keep improving after the course ends.', 'Regular practice with real datasets builds confidence quickly.'],
  },
  {
    title: 'Sharing Results',
    lines: ['A data story is a short explanation that links a chart to the decision it supports.', 'Clear titles and labels help readers understand a chart in a few seconds.'],
  },
  {
    title: 'Keep Practising',
    lines: ['A practice project is a small task that lets you apply a new skill to real data.', 'Many analysts set aside one hour each week for practice.'],
  },
  {
    title: 'Summary',
    lines: [
      '• Responsible data work protects the people behind every record.',
      '• A portfolio of small projects shows employers what you can do.',
      '• Learning continues long after this course through practice and community.',
    ],
  },
  // 37–40: back matter.
  {
    title: 'Additional Resources',
    lines: [
      'Ana Torres : Asking better questions of your data',
      'Marcus Lee : Why clean data matters more than big data',
      'Priya Nair : From spreadsheets to dashboards in one afternoon',
      'Tom Becker : Telling clear stories with simple charts',
    ],
  },
  { lines: ['Sara Klein : Getting started with open datasets', 'Omar Haddad : Privacy by design for small teams', 'Lena Park : How mentors speed up learning'] },
  { lines: ['Thanks for learning with us!', 'We hope this course helps you in your next project.'] },
  { lines: ['Follow us on social media for new lessons every week.', 'Northwind Learning on LinkedIn, YouTube and Instagram'] },
];

const ES_MANUAL: ManualPage[] = [
  {
    noise: false,
    lines: [
      'Acerca de la editorial',
      'Editorial Norte® es una editorial independiente que actualmente se encuentra en Lima,',
      'Perú. Diseña cursos breves y prácticos para personas adultas.',
      '© 2026 Editorial Norte. Todos los derechos reservados.',
    ],
  },
  {
    noise: false,
    lines: ['Tu insignia digital', '• Reconocimiento: Muestra a tu empleador un registro verificado de tus habilidades.', '• Validez: La insignia no caduca y cualquiera puede comprobarla.'],
  },
  { lines: ['Capítulo 1', 'Fundamentos del análisis de datos'] },
  {
    title: '¿Qué es el análisis de datos?',
    lines: [
      'El análisis de datos simplemente significa examinar hechos y cifras para responder una pregunta clara.',
      'Las tiendas revisan sus ventas para decidir qué productos pedir cada semana.',
      'Los hospitales estudian los tiempos de espera para organizar mejor los turnos.',
    ],
  },
  {
    title: '¿Qué es el análisis de datos?',
    lines: [
      'Estos datos ayudan a los equipos a decidir dónde invertir su tiempo.',
      'Esto permite detectar problemas antes de que sean costosos.',
      'Las organizaciones que usan bien sus datos toman decisiones más rápidas y coherentes.',
    ],
  },
  {
    title: 'Conceptos clave',
    lines: [
      'Un tablero es una pantalla que muestra de un vistazo las cifras más importantes de un equipo.',
      'Los analistas combinan varias muestras pequeñas en una sola muestra mayor.',
      'Esta técnica se conoce como agrupación de datos.',
      'Lucía Paz es una investigadora que diseñó la primera versión del portal de datos.',
      'Ejemplo: Una tienda que cuenta a sus visitantes cada hora del día.',
      'Resultado: La respuesta que el análisis da a la pregunta original.',
    ],
  },
  {
    title: 'En resumen',
    lines: ['• El análisis de datos convierte hechos en respuestas útiles para decidir.', '• Una buena pregunta facilita cada paso posterior del análisis.'],
  },
  { lines: ['2. Preparar y limpiar los datos antes de', 'construir un modelo'] },
  {
    title: 'Limpieza de los datos',
    lines: [
      'El proceso de revisar los registros para encontrar errores antes del análisis se denomina limpieza de datos.',
      'Algunos equipos completan los valores faltantes con herramientas estadísticas llamadas imputación estadística.',
      'Un valor atípico es un dato que se aleja mucho de la mayoría de los demás valores.',
    ],
  },
  {
    title: 'Exploración de los datos',
    lines: [
      'Los analistas revisan cada columna para conocer su rango, sus vacíos y sus valores raros.',
      'Este examen se conoce como exploración de datos.',
      'Un conjunto de validación es una parte de los datos que se reserva para probar el modelo.',
    ],
  },
  {
    title: 'Exploración de los datos',
    lines: ['Ellos comparan los resultados antes de publicar un modelo.', 'Un conjunto de prueba es una parte de los datos que se usa solo una vez al final.'],
  },
  {
    title: 'Resumen',
    lines: ['• Los datos limpios son la base de todo modelo confiable.', '• La exploración revela vacíos y valores atípicos a tiempo.'],
  },
  {
    title: 'Recursos adicionales',
    lines: ['Ana Torres : Cómo hacer mejores preguntas a tus datos', 'Marcos León : Por qué importan los datos limpios', 'Lucía Paz : De las hojas de cálculo a los tableros'],
  },
  { lines: ['¡Gracias por aprender con nosotros!', 'Esperamos que este curso te ayude en tu próximo proyecto.'] },
  { lines: ['Síguenos en redes sociales para recibir nuevas lecciones.'] },
];

/** The English slide-deck manual: 40 text-only pages, three chapters, with the expectations the tests check. */
export function slideDeckManual() {
  return {
    segments: manualSegments(EN_MANUAL, 'Northwind Learning · Data Skills Program'),
    chapters: ['1. Recognise Everyday Uses of Data Analysis', '2. Prepare and Clean Your Data Before Building a Model', '3. Take it Further: Keep Learning About Data Analysis'],
    frontMatterPages: [1, 2, 3, 4],
    backMatterPages: [37, 38, 39, 40],
    recapFirst: ['Data analysis turns raw facts into answers that support real decisions.', 'Clean data is the foundation of every reliable model.', 'Responsible data work protects the people behind every record.'],
    reverseTerms: ['Data pooling', 'Data cleaning', 'Statistical imputation', 'Fine-tuning', 'Data exploration'],
    patternTerms: ['Data analysis', 'Outliers', 'Data labelling', 'Feature selection', 'Model evaluation', 'High error rate', 'Online communities'],
    rejectedTerms: ['Elena Ruiz', 'Ana Torres', 'Step 1', 'Step n-3', 'Result', 'Example', 'Accuracy', 'Define the goal', 'Collect the data', 'Data quality', 'Image recognition', 'Speech recognition', 'Data analysis simply', 'Recognition'],
  };
}

/** The Spanish slide-deck manual: 15 text-only pages, two chapters ("Capítulo 1" and a numbered title). */
export function slideDeckManualEs() {
  return {
    segments: manualSegments(ES_MANUAL, 'Editorial Norte · Programa de Datos'),
    chapters: ['Capítulo 1 Fundamentos del análisis de datos', '2. Preparar y limpiar los datos antes de construir un modelo'],
    frontMatterPages: [1, 2],
    backMatterPages: [13, 14, 15],
    recapFirst: ['El análisis de datos convierte hechos en respuestas útiles para decidir.', 'Los datos limpios son la base de todo modelo confiable.'],
    reverseTerms: ['Agrupación de datos', 'Limpieza de datos', 'Imputación estadística', 'Exploración de datos'],
    patternTerms: ['Análisis de datos', 'Tablero', 'Valor atípico'],
    rejectedTerms: ['Lucía Paz', 'Ana Torres', 'Ejemplo', 'Resultado', 'Análisis de datos simplemente', 'Reconocimiento'],
  };
}
