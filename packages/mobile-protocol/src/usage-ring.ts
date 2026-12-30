import type { UsageSeverity } from "./usage";

/**
 * How a usage ring is drawn, for the desktop's rail, the phone and the website alike. An account
 * with a short and a long window has one arc for each: the short window's is the short one over the
 * top and the long window's the long one around the bottom, so length and order both name them.
 * Each empties from its right end. One with a single limit has nothing to tell apart, so its level
 * runs clockwise from the top and gives each percent the whole ring's length.
 */

/** How loudly a share of a window that is left should speak. */
export function resolveUsageSeverity(remainingPercent: number): UsageSeverity {
  if (remainingPercent <= 0) return "exhausted";
  if (remainingPercent <= 15) return "critical";
  if (remainingPercent <= 35) return "low";
  return "normal";
}

/** What one arc, or the whole ring, shows. `credits` is a used-up window credits carry on from. */
export type UsageRingLevel =
  | { readonly percent: number; readonly tone: UsageSeverity | "credits" }
  | "unknown";

export type UsageRingGauge =
  | { readonly kind: "arcs"; readonly short: UsageRingLevel; readonly long: UsageRingLevel }
  /** Without a level there is nothing to measure, and only the track shows. */
  | { readonly kind: "whole"; readonly level: UsageRingLevel | null }
  /** Work under way: what is still to come is dotted, so it never reads as a level. */
  | { readonly kind: "progress"; readonly percent: number }
  /** An account not signed in: the ring opens at the lower right around a plus. */
  | { readonly kind: "open" };

export type UsageRingArc = "short" | "long";

/** One stroke in the 28 by 28 box, with round caps and no fill. */
export interface UsageRingStroke {
  readonly part: "track" | "level";
  readonly arc: UsageRingArc | null;
  readonly path: string;
  readonly width: number;
  readonly tone: "ink" | "low" | "critical";
  readonly opacity: number;
  readonly dash?: readonly [length: number, gap: number];
}

export const USAGE_RING_VIEW_BOX = "0 0 28 28";

const CENTER = 14;
const RADIUS = 12;
const WIDTH = 2.3;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** How far a round end reaches past its path, in degrees. */
const ROUND_END = ((WIDTH / 2) * 360) / CIRCUMFERENCE;

const LEVEL_OPACITY = 0.7;
const TRACK_OPACITY = 0.12;
/** A low arc's track takes its color too, so the warning does not shrink with the level. */
const TONED_TRACK_OPACITY = 0.24;
const EMPTY_TRACK_OPACITY = 0.48;
const UNKNOWN_OPACITY = 0.38;
/** An old reading keeps its length and fades. */
const FADED = 0.45;

/** A point on the ring, in degrees clockwise from the top. */
const point = (degrees: number): readonly [number, number] => {
  const radians = (degrees * Math.PI) / 180;
  return [CENTER + RADIUS * Math.sin(radians), CENTER - RADIUS * Math.cos(radians)];
};
const at = (degrees: number) =>
  point(degrees)
    .map((value) => value.toFixed(3))
    .join(" ");
const arcPath = (from: number, to: number) =>
  `M${at(from)}A${RADIUS} ${RADIUS} 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${at(to)}`;
const circle = (from: number) =>
  `M${at(from)}A${RADIUS} ${RADIUS} 0 0 1 ${at(from + 180)}A${RADIUS} ${RADIUS} 0 0 1 ${at(from + 360)}`;

/** A window's arc, drawn from its left end to its right one. */
const windowArc = (from: number, to: number) => ({
  path: arcPath(from, to),
  length: (CIRCUMFERENCE * Math.abs(to - from)) / 360,
});
const WINDOW_ARCS: Readonly<Record<UsageRingArc, ReturnType<typeof windowArc>>> = {
  short: windowArc(-50, 50),
  long: windowArc(280, 80),
};
const WHOLE_PATH = circle(0);
const SWEEP_PATH = circle(ROUND_END);

const round = (value: number) => Number(value.toFixed(3));
const clampPercent = (percent: number) => Math.max(0, Math.min(100, percent));

/** Dots about 3.9 apart, ending on a dot; the slack keeps a renderer's length rounding off it. */
const dots = (length: number): readonly [number, number] => [
  0.01,
  round((length - 0.2) / Math.round(length / 3.9) - 0.01),
];

/**
 * A share of the whole ring, clockwise from the top. Its round ends count toward its length, so
 * 50% ends at the very bottom and 97% still shows a gap.
 */
const sweep = (percent: number): Pick<UsageRingStroke, "path" | "dash"> => ({
  path: SWEEP_PATH,
  // A full circle has no ends to round.
  ...(percent < 100
    ? {
        dash: [
          round(Math.max(0.01, (CIRCUMFERENCE * percent) / 100 - WIDTH)),
          round(CIRCUMFERENCE * 2),
        ],
      }
    : {}),
});

function levelStrokes(
  arc: UsageRingArc | null,
  level: UsageRingLevel | null,
  faded: boolean,
): readonly UsageRingStroke[] {
  const { path, length } = arc ? WINDOW_ARCS[arc] : { path: WHOLE_PATH, length: CIRCUMFERENCE };
  const base = { arc, path, width: WIDTH } as const;
  if (level === "unknown")
    return [
      {
        ...base,
        part: "track",
        tone: "ink",
        opacity: UNKNOWN_OPACITY,
        dash: dots(length),
      },
    ];
  if (level === null) return [{ ...base, part: "track", tone: "ink", opacity: TRACK_OPACITY }];
  const percent = clampPercent(level.percent);
  const tone =
    level.tone === "normal"
      ? "ink"
      : level.tone === "low" || level.tone === "credits"
        ? "low"
        : "critical";
  const track: UsageRingStroke = {
    ...base,
    part: "track",
    tone,
    opacity:
      tone === "ink" ? TRACK_OPACITY : percent <= 0 ? EMPTY_TRACK_OPACITY : TONED_TRACK_OPACITY,
  };
  if (percent <= 0) return [track];
  return [
    track,
    {
      ...base,
      part: "level",
      tone,
      opacity: round((tone === "ink" ? LEVEL_OPACITY : 1) * (faded ? FADED : 1)),
      ...(arc
        ? { dash: [round((length * percent) / 100), round(length * 2)] as const }
        : sweep(percent)),
    },
  ];
}

const OPEN_CENTER = 135;
const OPEN_HALF = 35;
const PLUS_ARM = 3.2;
const PLUS = (() => {
  const [x, y] = point(OPEN_CENTER).map(round) as [number, number];
  return `M${round(x - PLUS_ARM)} ${y}H${round(x + PLUS_ARM)}M${x} ${round(y - PLUS_ARM)}V${round(y + PLUS_ARM)}`;
})();

/** The strokes of one ring, in the order they are painted. */
export function drawUsageRing(gauge: UsageRingGauge, faded = false): readonly UsageRingStroke[] {
  switch (gauge.kind) {
    case "arcs":
      return [
        ...levelStrokes("short", gauge.short, faded),
        ...levelStrokes("long", gauge.long, faded),
      ];
    case "whole":
      return levelStrokes(null, gauge.level, faded);
    case "open":
      return [
        {
          part: "track",
          arc: null,
          path: arcPath(OPEN_CENTER + OPEN_HALF, 360 + OPEN_CENTER - OPEN_HALF),
          width: WIDTH,
          tone: "ink",
          opacity: TRACK_OPACITY,
        },
        { part: "level", arc: null, path: PLUS, width: 2, tone: "ink", opacity: LEVEL_OPACITY },
      ];
    case "progress": {
      const percent = clampPercent(gauge.percent);
      if (percent <= 0) return levelStrokes(null, "unknown", faded);
      // Dots mark only what is still to come, clear of the arc's two round ends.
      const from = Math.max(percent * 3.6, 2 * ROUND_END) + 18;
      const to = 342;
      const rest = ((to - from) * CIRCUMFERENCE) / 360;
      return [
        ...(rest > 3.9
          ? [
              {
                part: "track",
                arc: null,
                path: arcPath(from, to),
                width: WIDTH,
                tone: "ink",
                opacity: UNKNOWN_OPACITY,
                dash: dots(rest),
              } as const,
            ]
          : []),
        {
          part: "level",
          arc: null,
          width: WIDTH,
          tone: "ink",
          opacity: LEVEL_OPACITY,
          ...sweep(percent),
        },
      ];
    }
  }
}

/**
 * The mark beside a limit's name that says which arc of the ring is its own: that arc in ink and
 * the other faint, or both faint for a limit the ring leaves out.
 */
export function drawUsageRingArcMark(
  arc: UsageRingArc | null,
  tone: UsageRingStroke["tone"],
): readonly UsageRingStroke[] {
  return (["short", "long"] as const).map((side) => ({
    part: side === arc ? "level" : "track",
    arc: side,
    path: WINDOW_ARCS[side].path,
    width: 4.4,
    tone: side === arc ? tone : "ink",
    opacity: side !== arc ? 0.16 : tone === "ink" ? LEVEL_OPACITY : 1,
  }));
}
