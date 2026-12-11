/**
 * AP-UI-01: the theme's key text/background pairs meet WCAG 2.x AA, computed from the token values in
 * apps/web/src/app/globals.css (4.5:1 for body text, 3:1 for large text and UI such as focus outlines). No browser:
 * it reads the CSS file, so changing a token re-checks every pair that uses it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CSS = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/web/src/app/globals.css'), 'utf8');
const TOKENS = new Map([...CSS.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1]!, m[2]!.toLowerCase()]));

type Rgb = [number, number, number];
const rgb = (token: string): Rgb => {
  const hex = TOKENS.get(token);
  assert.ok(hex, `token --color-${token} is defined in globals.css`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
};
/** A colour at `alpha` over a background (as `text-ivory/85` renders). */
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => fg.map((c, i) => c * alpha + bg[i]! * (1 - alpha)) as Rgb;
const luminance = ([r, g, b]: Rgb) => {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
export const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const TEXT = 4.5;
const UI = 3;
/** [what, foreground, background, minimum]. Foreground may be blended (token at an alpha over the background). */
const PAIRS: Array<[string, Rgb, Rgb, number]> = [
  ['body text on the page', rgb('slate-900'), rgb('ivory'), TEXT],
  ['body text on a card', rgb('slate-900'), rgb('white'), TEXT],
  ['muted text on a card (slate-600)', rgb('slate-600'), rgb('white'), TEXT],
  ['hint text on a card (slate-500)', rgb('slate-500'), rgb('white'), TEXT],
  ['muted text on the page', rgb('slate-600'), rgb('ivory'), TEXT],
  ['muted text on a tinted panel (slate-50)', rgb('slate-600'), rgb('slate-50'), TEXT],
  ['link on a card', rgb('brand-700'), rgb('white'), TEXT],
  ['heading (brand-600) on a card', rgb('brand-600'), rgb('white'), TEXT],
  ['white on brand-600 (primary button, header)', rgb('white'), rgb('brand-600'), TEXT],
  ['white on brand-700 (primary button hover)', rgb('white'), rgb('brand-700'), TEXT],
  ['header text (ivory) on the navy header', rgb('ivory'), rgb('brand-600'), TEXT],
  ['sidebar text (ivory/85) on the sidebar navy', over(rgb('ivory'), 0.85, rgb('forest-900')), rgb('forest-900'), TEXT],
  ['sidebar section label (gold-300) on the sidebar navy', rgb('gold-300'), rgb('forest-900'), TEXT],
  ['banner kicker (gold-200) on brand-800', rgb('gold-200'), rgb('brand-800'), TEXT],
  ['focus outline on dark (gold-300 on the sidebar)', rgb('gold-300'), rgb('forest-900'), UI],
  ['focus outline on dark (gold-300 on the header)', rgb('gold-300'), rgb('brand-600'), UI],
  ['focus outline on light (brand-700 on a card)', rgb('brand-700'), rgb('white'), UI],
  ['accent text (gold-600) on a card', rgb('gold-600'), rgb('white'), TEXT],
  ['muted grey (olive) on a card', rgb('olive'), rgb('white'), TEXT],
  ['table head text (slate-700) on parchment', rgb('slate-700'), rgb('parchment'), TEXT],
  ['brand badge', rgb('brand-700'), rgb('brand-50'), TEXT],
  ['neutral badge', rgb('slate-700'), rgb('slate-100'), TEXT],
  ['success badge/alert', rgb('emerald-800'), rgb('emerald-50'), TEXT],
  ['warning badge', rgb('amber-800'), rgb('amber-50'), TEXT],
  ['accent badge (amber-900 on gold-100)', rgb('amber-900'), rgb('gold-100'), TEXT],
  ['error alert and danger badge', rgb('red-800'), rgb('red-50'), TEXT],
  ['field error text', rgb('red-700'), rgb('white'), TEXT],
  ['unread badge (slate-900 on gold-400)', rgb('slate-900'), rgb('gold-400'), TEXT],
];

describe('theme contrast (AP-UI-01, WCAG AA)', () => {
  it('reads the theme tokens from globals.css', () => {
    for (const family of ['brand-600', 'brand-700', 'slate-900', 'slate-600', 'white', 'ivory', 'forest-900', 'gold-300']) assert.ok(TOKENS.has(family), family);
    assert.equal(TOKENS.get('brand-600'), '#0b2f5b');
  });

  for (const [what, fg, bg, minimum] of PAIRS) {
    it(`${what}: at least ${minimum}:1`, () => {
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= minimum, `${what}: ${ratio.toFixed(2)}:1 is below ${minimum}:1`);
    });
  }
});
