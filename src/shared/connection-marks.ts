/**
 * The marks that tell one custom endpoint's connection from another, in the order people see them:
 * two of each color, so eight connections never share one. There are as many marks as connections
 * a Profile keeps, so choosing for the person never repeats a mark either.
 */
const MARK_HUES = {
  weave: "coral",
  bars: "amber",
  lattice: "green",
  rings: "teal",
  ring: "sky",
  trefoil: "indigo",
  bight: "violet",
  arcs: "pink",
  loop: "coral",
  clasp: "amber",
  penta: "green",
  rope: "teal",
  nested: "sky",
  thread: "indigo",
  chain: "violet",
  plait: "pink",
} as const;

export type ConnectionMark = keyof typeof MARK_HUES;

export const CONNECTION_MARKS = Object.keys(MARK_HUES) as [ConnectionMark, ...ConnectionMark[]];

/** FNV-1a, folded so that its low bits, which choose the mark, depend on the whole text. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1)
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return (value ^ (value >>> 15)) >>> 0;
}

/**
 * The mark a new connection starts with: one no other connection has, in a color none has while
 * there is one. The connection's own id decides among those, so people's first marks differ.
 */
export function pickConnectionMark(
  connectionId: string,
  taken: readonly ConnectionMark[],
): ConnectionMark {
  const hues = new Set(taken.map((mark) => MARK_HUES[mark]));
  const free = CONNECTION_MARKS.filter((mark) => !taken.includes(mark));
  const fresh = free.filter((mark) => !hues.has(MARK_HUES[mark]));
  const pool = fresh.length ? fresh : free.length ? free : CONNECTION_MARKS;
  return pool[hash(connectionId) % pool.length]!;
}
