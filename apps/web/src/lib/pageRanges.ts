/** Page numbers for people: 3, 7, 8, 9, 12 → "3, 7–9, 12". */
export function pageRanges(pages: readonly number[]): string {
  const ranges: Array<[number, number]> = [];
  for (const page of [...pages].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && page <= last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(', ');
}
