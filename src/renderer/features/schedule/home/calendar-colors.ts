/** Hues that stay apart from each other as a thin stripe, in either appearance. */
const HUES = [
  "#2783de",
  "#8b6cd8",
  "#d98324",
  "#46a171",
  "#d1587a",
  "#17a6a4",
  "#b18869",
  "#d04a52",
] as const;

const hash = (text: string): number => {
  let value = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1)
    value = Math.imul(value ^ text.charCodeAt(index), 16_777_619);
  return value >>> 0;
};

/**
 * One colour for each source. A source keeps its colour while others come and go, and two share
 * one only when there are more sources than hues.
 */
export const sourceColors = (ids: readonly string[]): ReadonlyMap<string, string> => {
  const taken = new Set<number>();
  return new Map(
    ids.toSorted().map((id) => {
      if (taken.size === HUES.length) taken.clear();
      let hue = hash(id) % HUES.length;
      while (taken.has(hue)) hue = (hue + 1) % HUES.length;
      taken.add(hue);
      return [id, HUES[hue]!];
    }),
  );
};
