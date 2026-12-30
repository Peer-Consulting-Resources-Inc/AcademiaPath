/**
 * AP-REBUILD-01B, found by reading real module files: small titles that name an example or a note are titles, a module's
 * first section always has one, and lists of "Name: definition" give their key terms however long the list and its
 * definitions are. The same for a PDF's text layer and for the PDF reader. Made-up PDFs only.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Block, StudyPack } from '../../src/study-packs/types.js';
import { sectionVisuals } from '../../src/study-packs/visuals.js';
import { flowPage, layoutPdf, wrap, type LayoutPage, type Part, type Placed } from '../helpers/pdf-layout.js';
import { describeBothPaths } from '../helpers/pdf-reader.js';

const TEXT = 'A warehouse keeps goods in a known place until somebody needs them. Every shelf has a label, and every label has a number that the stock list repeats.';
const TEXT2 = 'The stock list is the written record of what is on each shelf. It changes with every delivery and with every order that leaves the building.';
const sectionsOf = (pack: StudyPack) => pack.modules.flatMap((module) => module.sections);
const blocksOf = (section: ReturnType<typeof sectionsOf>[number]): Block[] => section.cards.flatMap((card) => card.blocks);

type Styled = { text: string; size?: number; bold?: boolean };
function styledPage(parts: Styled[]): LayoutPage {
  const items: Placed[] = [];
  let y = 80;
  for (const { text, size = 11, bold } of parts) {
    const out = wrap(text, { x: 60, y, width: 475, size }, { bold });
    items.push(...out.items);
    y = out.y + 8;
  }
  return { items };
}

describeBothPaths('AP-REBUILD-01B: small titles', (build) => {
  const LABELLED = ['Example: the empty shelf', 'Case study: the Harbour Depot', 'Example 2', 'Ejemplo: el estante vacío', 'Note: when a label falls off'];
  const styles: Array<[string, Partial<Styled>]> = [['larger and bold', { size: 14, bold: true }], ['bold', { bold: true }], ['larger', { size: 13 }]];
  for (const [name, style] of styles) {
    it(`that name an example, a case study or a note are titles like the others (${name})`, async () => {
      const titles = ['Shelf labels', ...LABELLED];
      const pack = await build(layoutPdf([styledPage([{ text: 'Module 1: Receiving goods', size: 20, bold: true }, ...titles.flatMap((text, index) => [{ text, ...style }, { text: index % 2 ? TEXT2 : TEXT }])])]), 'titles');
      assert.deepEqual(sectionsOf(pack).map((section) => section.title), titles);
      // Its text is shown on an example card, not as body text.
      const cards = sectionsOf(pack).map((section) => sectionVisuals(blocksOf(section), section.title).map((visual) => visual.kind));
      assert.deepEqual(cards, [[], ['example'], ['example'], ['example'], ['example'], []]);
    });
  }

  it('the text before a module’s first title has the module’s title', async () => {
    const pack = await build(layoutPdf([flowPage([{ h1: 'Module 1: Receiving goods' }, { p: TEXT }, { h2: 'Shelf labels' }, { p: TEXT2 }]), flowPage([{ h1: 'Module 2: Storing goods' }, { p: TEXT }])]), 'first');
    assert.deepEqual(pack.modules.map((module) => [module.title, module.sections.map((section) => section.title)]), [
      ['Module 1: Receiving goods', ['Module 1: Receiving goods', 'Shelf labels']],
      ['Module 2: Storing goods', ['Module 2: Storing goods']],
    ]);
  });
});

describeBothPaths('AP-REBUILD-01B: lists of "Name: definition"', (build) => {
  const ROLES = ['Shift leader: the person who plans the work of the day and answers for it.', 'Stock clerk: the person who writes every movement of goods in the stock list.', 'Loader: the person who carries parcels between the gate and the shelves.'];
  const TECHNIQUES = [
    'Cycle counting: a method that counts a few shelves every day instead of all of them once a year.',
    'Cross docking: a way of moving goods from one lorry to another without storing them.',
    'Zone picking: a way of working in which every person collects goods from one area only.',
    'Slotting: the choice of the best shelf for every product by its size and its demand.',
  ];
  const nameOf = (item: string) => item.split(':')[0]!;
  const termsOf = async (parts: Part[]) => {
    const pack = await build(layoutPdf([flowPage([{ h1: 'Module 1: The warehouse team' }, { p: TEXT }, { h2: 'Who does what' }, ...parts])]), 'terms');
    return pack.modules.flatMap((module) => module.keyTerms);
  };

  it('give a key term each, with or without bullets, also when every line is full', async () => {
    for (const parts of [[{ bullets: ROLES }], ROLES.map((p) => ({ p }))] as Part[][]) assert.deepEqual((await termsOf(parts)).map((term) => term.term), ROLES.map(nameOf));
  });

  it('give all of them when the list is long, or when one item is a plain remark', async () => {
    const all = [...ROLES, ...TECHNIQUES];
    for (const parts of [[{ bullets: all }], all.map((p) => ({ p })), [{ bullets: [...all, 'Everybody helps when a lorry arrives late'] }]] as Part[][]) assert.deepEqual((await termsOf(parts)).map((term) => term.term), all.map(nameOf));
  });

  it('take the first sentences of an item that goes on after its definition', async () => {
    const more = ' In the morning the team opens the building, gives everybody a zone and prints the list of the day, and in the evening it closes the gate, counts the empty boxes and writes down what is still missing on the shelves.';
    const terms = await termsOf([{ bullets: ROLES.map((item) => item + more) }]);
    assert.deepEqual(terms.map((term) => [term.term, term.definition]), ROLES.map((item) => [nameOf(item), `T${item.slice(item.indexOf(': t') + 3)}`]));
    assert.ok(terms.every((term) => ROLES.includes(term.quote)), 'the quote is what the document says');
  });

  it('are not made of plain lists with one name in them', async () => {
    assert.deepEqual(await termsOf([{ bullets: ['Check every label twice', 'Loader: the person who carries parcels between the gate and the shelves.', 'Close the gate in the evening', 'Never climb a shelf without help'] }]), []);
  });
});
