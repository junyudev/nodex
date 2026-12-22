const RANK_WIDTH = 32;

export const isFractionalRankKey = (value: string): boolean =>
  value.length === RANK_WIDTH && /^[0-9a-f]{32}$/.test(value);
