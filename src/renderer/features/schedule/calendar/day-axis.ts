import { DAY_MINUTES } from "../../../../shared/page-schedule";

/** How the minutes of a day lie along a screen, and what fits between two of them. */

/** The height of an hour that is drawn in full. */
export const HOUR = 52;
/** The height of one end of the night when it is folded, however many hours it holds. */
const FOLD_HEIGHT = 40;
/** The day between the two ends of the night is never shorter than this. */
const SHORTEST_DAY = 4;

/** The hours a day starts and ends at. What lies outside them is the night. */
export interface DayHours {
  readonly morning: number;
  readonly evening: number;
}

export const DEFAULT_DAY: DayHours = { morning: 7, evening: 22 };

export const isDayHours = ({ morning, evening }: DayHours): boolean =>
  Number.isInteger(morning) &&
  Number.isInteger(evening) &&
  morning >= 0 &&
  evening <= 24 &&
  evening - morning >= SHORTEST_DAY;

/** The same day with one end elsewhere, as far as the other end allows. */
export const moveDayEnd = (day: DayHours, end: keyof DayHours, hour: number): DayHours =>
  end === "morning"
    ? { ...day, morning: Math.min(Math.max(0, hour), day.evening - SHORTEST_DAY) }
    : { ...day, evening: Math.max(Math.min(24, hour), day.morning + SHORTEST_DAY) };

/** A stretch of a day, in minutes. */
export interface Stretch {
  readonly from: number;
  readonly to: number;
}

/** The parts of a day that are night: before the morning, after the evening, or neither. */
export const nightOf = ({ morning, evening }: DayHours): readonly Stretch[] =>
  [
    { from: 0, to: morning * 60 },
    { from: evening * 60, to: DAY_MINUTES },
  ].filter(({ from, to }) => to > from);

export interface DayAxis {
  readonly height: number;
  /** What is drawn in full. */
  readonly open: Stretch;
  /** What is folded into a strip. */
  readonly folds: readonly Stretch[];
}

/** A day drawn from midnight to midnight, or with its night folded away. */
export const dayAxis = (folded: DayHours | null): DayAxis => {
  const open = folded
    ? { from: folded.morning * 60, to: folded.evening * 60 }
    : { from: 0, to: DAY_MINUTES };
  const folds = folded ? nightOf(folded) : [];
  return {
    height: ((open.to - open.from) / 60) * HOUR + folds.length * FOLD_HEIGHT,
    open,
    folds,
  };
};

/** Where the hours drawn in full begin. */
const openTop = ({ open }: DayAxis): number => (open.from > 0 ? FOLD_HEIGHT : 0);

export const topOf = (axis: DayAxis, minute: number): number => {
  const { open } = axis;
  if (minute < open.from) return (minute / open.from) * FOLD_HEIGHT;
  const end = openTop(axis) + ((Math.min(minute, open.to) - open.from) / 60) * HOUR;
  return minute <= open.to
    ? end
    : end + ((minute - open.to) / (DAY_MINUTES - open.to)) * FOLD_HEIGHT;
};

export const minuteAt = (axis: DayAxis, y: number): number => {
  const { open, height } = axis;
  const top = openTop(axis);
  const bottom = top + ((open.to - open.from) / 60) * HOUR;
  if (y < top) return (y / top) * open.from;
  if (y <= bottom) return open.from + ((y - top) / HOUR) * 60;
  return open.to + ((y - bottom) / (height - bottom)) * (DAY_MINUTES - open.to);
};

/** The fold that hides a moment. The edges of the open day are open. */
export const foldAt = ({ open, folds }: DayAxis, minute: number): Stretch | null =>
  minute < open.from ? (folds[0] ?? null) : minute > open.to ? (folds.at(-1) ?? null) : null;

/** The fold a stretch lies in as a whole. One that reaches out of it is drawn in the open. */
export const foldOf = (axis: DayAxis, { from, to }: Stretch): Stretch | null =>
  axis.folds.find((fold) => from >= fold.from && to <= fold.to) ?? null;

/** The height of a stretch, a hairline short of whatever follows it. */
export const heightOf = (axis: DayAxis, { from, to }: Stretch): number =>
  Math.max(topOf(axis, to) - topOf(axis, from) - 1, SHORTEST_BLOCK);

/** Nothing is drawn shorter than a quarter of an hour. */
export const SHORTEST_BLOCK = HOUR / 4 - 1;

/** The text a block of some height has room for. */
export interface BlockText {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly lines: number;
}

const TEXT_SIZES = [
  [12, 15],
  [11, 14],
  [10, 12],
] as const;
/** What a block with more than one line keeps free above and below them. */
export const BLOCK_PADDING = 3;

/** The largest text that fits, so a short block says what it is instead of cutting it off. */
export const blockText = (height: number): BlockText => {
  const [fontSize, lineHeight] = TEXT_SIZES.find(([, line]) => line <= height) ?? TEXT_SIZES[2];
  const lines = Math.max(1, Math.floor((height - 2 * BLOCK_PADDING) / lineHeight));
  return { fontSize, lineHeight, lines };
};
