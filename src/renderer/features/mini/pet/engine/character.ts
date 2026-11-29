import { MINI_PET_MAX_LAYERS } from "../../../../../shared/mini-pet";

type Guard<T> = (value: unknown) => value is T;
type Checked<G> = G extends Guard<infer T> ? T : never;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object<const Fields extends Record<string, Guard<unknown>>>(fields: Fields) {
  return (value: unknown): value is { readonly [K in keyof Fields]: Checked<Fields[K]> } =>
    record(value) &&
    Object.keys(value).length === Object.keys(fields).length &&
    Object.entries(fields).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));
}

function tuple<const Items extends readonly Guard<unknown>[]>(...items: Items) {
  return (value: unknown): value is { readonly [K in keyof Items]: Checked<Items[K]> } =>
    Array.isArray(value) &&
    value.length === items.length &&
    items.every((check, index) => check(value[index]));
}

function list<T>(item: Guard<T>, min: number, max = min) {
  return (value: unknown): value is readonly T[] => {
    if (!Array.isArray(value) || value.length < min || value.length > max) return false;
    for (let index = 0; index < value.length; index += 1) {
      if (!item(value[index])) return false;
    }
    return true;
  };
}

function oneOf<const T extends string>(...choices: readonly T[]) {
  return (value: unknown): value is T => choices.some((choice) => choice === value);
}

function nullable<T>(check: Guard<T>) {
  return (value: unknown): value is T | null => value === null || check(value);
}

function number(min: number, max: number, integer = false): Guard<number> {
  return (value): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max &&
    (!integer || Number.isInteger(value));
}

export const MAX_TEXTURE_SIDE = 2048;
export const MAX_LAYER_PIXELS = 16 * 1024 * 1024;
const coordinate = number(-8192, 8192);
const length = number(1, 4096);
const unit = number(0, 1);
const angle = number(-Math.PI, Math.PI);
const ratio = number(-8, 8);
const point = tuple(coordinate, coordinate);
const radii = tuple(length, length);
const dimension = number(1, MAX_TEXTURE_SIDE, true);
const faceDimension = number(1, 1024, true);

const span: Guard<readonly [number, number]> = (value): value is readonly [number, number] =>
  point(value) && value[1] - value[0] >= 0.01;
const positiveSpan: Guard<readonly [number, number]> = (
  value,
): value is readonly [number, number] => span(value) && value[0] >= 0;

const rectangle = object({ x: coordinate, y: coordinate, width: length, height: length });
const ellipse = tuple(coordinate, coordinate, length, length);
const circle = tuple(coordinate, coordinate, length);
const gradient = tuple(coordinate, coordinate, coordinate, coordinate);
const color: Guard<string> = (value): value is string => {
  if (typeof value !== "string" || value.length > 48 || value !== value.trim()) return false;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
  const match =
    /^rgba\( *(\d{1,3}), *(\d{1,3}), *(\d{1,3}), *(0(?:\.\d+)?|1(?:\.0+)?|\.\d+) *\)$/.exec(value);
  return match !== null && match.slice(1, 4).every((channel) => Number(channel) <= 255);
};

const headRide = object({ depth: ratio, offset: coordinate, fade: nullable(span) });
const layerName: Guard<string> = (value): value is string =>
  typeof value === "string" && value.length <= 64 && /^[a-zA-Z0-9_-]+$/.exec(value)?.[0] === value;
const cells = number(1, 32, true);
const layer = { name: layerName, grid: tuple(cells, cells), head: nullable(headRide) };
const side = oneOf("left", "right");
const arm = { ...layer, side, pivot: point, reach: length, hem: positiveSpan };
const layerChecks = {
  hairBack: object({ ...layer, role: oneOf("hairBack"), part: span, hang: span, ripple: length }),
  tail: object({
    ...layer,
    role: oneOf("tail"),
    pivot: point,
    reach: length,
    axis: tuple(ratio, ratio),
  }),
  leg: object({
    ...layer,
    role: oneOf("leg"),
    side,
    pivot: point,
    bend: span,
    tuck: span,
    reach: length,
  }),
  body: object({
    ...layer,
    role: oneOf("body"),
    center: coordinate,
    radius: length,
    chest: span,
    twist: span,
    hem: span,
  }),
  arm: object({ ...arm, role: oneOf("arm") }),
  armPosed: object({ ...arm, role: oneOf("armPosed"), pose: oneOf("wave", "pawL", "pawR") }),
  bun: object({ ...layer, role: oneOf("bun"), trail: oneOf("near", "far"), gain: ratio }),
  ear: object({ ...layer, role: oneOf("ear"), side, pivot: point, reach: length }),
  headBase: object({ ...layer, role: oneOf("headBase") }),
  hairFront: object({
    ...layer,
    role: oneOf("hairFront"),
    fringe: tuple(coordinate, coordinate, coordinate),
    part: coordinate,
    lockWidth: length,
    hang: span,
  }),
  ahoge: object({ ...layer, role: oneOf("ahoge"), pivot: point, reach: length }),
  hairpin: object({
    ...layer,
    role: oneOf("hairpin"),
    pivot: point,
    transition: length,
    reach: length,
  }),
  faceUnder: object({ ...layer, role: oneOf("faceUnder") }),
  faceOver: object({ ...layer, role: oneOf("faceOver") }),
} as const;
export type Layer = Checked<(typeof layerChecks)[keyof typeof layerChecks]>;
const checkLayer: Guard<Layer> = (value): value is Layer => {
  if (!record(value) || typeof value.role !== "string" || !Object.hasOwn(layerChecks, value.role))
    return false;
  return layerChecks[value.role as keyof typeof layerChecks](value);
};

const irisPalette = object({
  ring: color,
  sky: color,
  dark: color,
  edge: color,
  mid: color,
  ring2: color,
  petal: color,
  pupil: color,
  spiral: color,
  bowl: ellipse,
  shade: ellipse,
});
const highlight = object({ ellipse, roll: angle, opacity: unit });
const shape = list(point, 14);
const mouths = object({
  smile: shape,
  cat: shape,
  flat: shape,
  pout: shape,
  frown: shape,
  open: shape,
  o: shape,
  hiss: shape,
  wavy: shape,
  yawn: shape,
});
export const MOUTH_SHAPES: readonly (keyof Checked<typeof mouths>)[] = [
  "smile",
  "cat",
  "flat",
  "pout",
  "frown",
  "open",
  "o",
  "hiss",
  "wavy",
  "yawn",
];

const face = object({
  origin: point,
  roll: angle,
  rect: object({ x: coordinate, y: coordinate, width: faceDimension, height: faceDimension }),
  restBlush: unit,
  eye: object({
    spacing: length,
    upper: list(point, 6),
    lower: list(point, 7),
    closed: list(point, 6),
    closedSmile: list(point, 6),
    smileLower: list(coordinate, 7),
    white: object({ gradient, stops: tuple(color, color, color, color), fill: rectangle }),
    squeeze: list(point, 3),
    squeezeWidth: length,
    spiral: object({ center: point, radius: length, width: length }),
    iris: object({
      left: irisPalette,
      right: irisPalette,
      radius: radii,
      center: point,
      gaze: radii,
      rimWidth: length,
      shadeColors: tuple(color, color),
      scallop: length,
      bowlRim: length,
      bowlBand: length,
      bowlLine: length,
      petalInset: coordinate,
      pupil: object({ offset: point, width: positiveSpan, height: radii }),
      glint: object({
        color,
        primary: circle,
        bloom: circle,
        dot: circle,
        scatter: tuple(highlight, highlight),
      }),
    }),
    lash: object({
      rise: list(point, 6),
      wingX: radii,
      wingY: radii,
      outerWidth: length,
      ink: object({ center: point, radius: positiveSpan, main: color, tip: color }),
      flicks: list(tuple(unit, coordinate, coordinate, number(1, 32, true)), 2),
      sheen: object({ color, width: length, offset: point }),
      bottom: object({ color, width: length, offsets: tuple(point, point) }),
      fold: object({ color, width: length, offsets: list(point, 3) }),
    }),
  }),
  brow: object({
    at: point,
    curve: list(point, 3),
    rgb: tuple(number(0, 255, true), number(0, 255, true), number(0, 255, true)),
    width: positiveSpan,
    lift: length,
    arch: length,
  }),
  blush: object({
    at: point,
    radius: length,
    aspect: number(0.05, 4),
    glow: color,
    glowEdge: color,
    hatch: color,
    hatches: list(coordinate, 3),
    line: tuple(point, point),
    width: length,
  }),
  nose: object({ shine: ellipse, shineColor: color, dot: circle, dotColor: color }),
  mouth: object({
    at: point,
    shapes: mouths,
    line: color,
    lineWidth: radii,
    fill: color,
    fillRect: rectangle,
    inner: tuple(
      object({ color, x: coordinate, bottomOffset: coordinate, rx: length, ry: positiveSpan }),
      object({ color, x: coordinate, bottomOffset: coordinate, rx: length, ry: positiveSpan }),
    ),
    fang: object({
      at: tuple(unit, unit),
      size: positiveSpan,
      fill: color,
      line: color,
      width: length,
    }),
    tongue: object({
      at: unit,
      radius: radii,
      offset: length,
      roll: angle,
      fill: color,
      width: length,
    }),
  }),
  tear: object({
    at: point,
    dropY: coordinate,
    stream: radii,
    dropSize: length,
    width: length,
    fill: color,
    stroke: color,
    highlight: color,
  }),
});

const workStar = object({
  at: coordinate,
  radius: length,
  orbit: radii,
  glow: length,
  glowColors: tuple(color, color),
  sheen: list(color, 7),
  orbitColors: tuple(color, color, color),
  front: color,
  back: color,
  streak: color,
  outline: color,
  outlineWidth: length,
});

const checkCharacter = object({
  canvas: object({ width: dimension, height: dimension }),
  view: rectangle,
  ground: point,
  grip: point,
  head: object({
    center: point,
    radius: radii,
    depth: length,
    neck: point,
    yawSlide: coordinate,
    trail: point,
  }),
  layers: list(checkLayer, 2, MINI_PET_MAX_LAYERS + 2),
  face,
  landmarks: object({
    crown: point,
    mouth: point,
    chest: point,
    palm: point,
    palmRaise: point,
    hips: point,
    tail: point,
    feet: point,
    cloth: point,
    sleeveTrail: length,
  }),
  hit: object({ head: radii, body: radii, tail: radii }),
  attention: object({
    eyeLine: coordinate,
    petRadius: length,
    lookReach: length,
    gazeReach: length,
    wakeRadius: length,
  }),
  workStar: nullable(workStar),
});

/** Measurements and palettes for a character built from the engine's fixed roles. */
export type PetCharacter = Checked<typeof checkCharacter>;
export type Point = Checked<typeof point>;
export type Rectangle = Checked<typeof rectangle>;
export type HeadRide = Checked<typeof headRide>;
export type FaceDesign = Checked<typeof face>;
export type IrisPalette = Checked<typeof irisPalette>;
export type WorkStar = Checked<typeof workStar>;

export function parsePetCharacter(value: unknown): PetCharacter | null {
  if (!checkCharacter(value)) return null;
  const names = new Set<string>();
  const slots = new Set<string>();
  for (const entry of value.layers) {
    if (names.has(entry.name)) return null;
    names.add(entry.name);
    if (
      entry.role === "hairFront" &&
      !(entry.fringe[0] < entry.fringe[1] && entry.fringe[1] < entry.fringe[2])
    )
      return null;
    if (entry.role === "armPosed" && entry.side !== (entry.pose === "pawL" ? "left" : "right"))
      return null;
    const slot =
      entry.role === "armPosed"
        ? entry.pose
        : entry.role === "arm"
          ? `arm:${entry.side}`
          : entry.role;
    if (
      entry.role !== "armPosed" &&
      entry.role !== "arm" &&
      entry.role !== "faceUnder" &&
      entry.role !== "faceOver"
    )
      continue;
    if (slots.has(slot)) return null;
    slots.add(slot);
  }
  return slots.has("faceUnder") && slots.has("faceOver") ? value : null;
}
