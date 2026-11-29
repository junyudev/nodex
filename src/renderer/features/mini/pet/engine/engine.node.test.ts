import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MOUTH_SHAPES, parsePetCharacter, type PetCharacter } from "./character";
import { Spring, Trail } from "./math";

const point = [0, 0] as const;
const size = [12, 12] as const;
const range = [1, 2] as const;
const circle = [0, 0, 1] as const;
const oval = [0, 0, 12, 12] as const;
const rect = { x: 0, y: 0, width: 32, height: 32 };
const ink = "#295486";
const palette = {
  ring: ink,
  sky: ink,
  dark: ink,
  edge: ink,
  mid: ink,
  ring2: ink,
  petal: ink,
  pupil: ink,
  spiral: ink,
  bowl: oval,
  shade: oval,
};
const points = (length: number) => Array.from({ length }, () => point);
const shapes = Object.fromEntries(MOUTH_SHAPES.map((name) => [name, points(14)]));
const faceLayer = { grid: [1, 1], head: { depth: 1, offset: 0, fade: null } } as const;
const fixture = {
  canvas: { width: 64, height: 64 },
  view: rect,
  ground: point,
  grip: point,
  head: { center: point, radius: size, depth: 1, neck: point, yawSlide: 1, trail: point },
  layers: [
    { ...faceLayer, name: "under", role: "faceUnder" },
    { ...faceLayer, name: "over", role: "faceOver" },
  ],
  face: {
    origin: point,
    roll: 0,
    rect,
    restBlush: 0,
    eye: {
      spacing: 12,
      upper: points(6),
      lower: points(7),
      closed: points(6),
      closedSmile: points(6),
      smileLower: [0, 1, 2, 3, 2, 1, 0],
      white: { gradient: [0, 0, 1, 1], stops: [ink, ink, ink, ink], fill: rect },
      squeeze: points(3),
      squeezeWidth: 1,
      spiral: { center: point, radius: 1, width: 1 },
      iris: {
        left: palette,
        right: palette,
        radius: size,
        center: point,
        gaze: size,
        rimWidth: 1,
        shadeColors: [ink, ink],
        scallop: 1,
        bowlRim: 1,
        bowlBand: 1,
        bowlLine: 1,
        petalInset: 0,
        pupil: { offset: point, width: range, height: size },
        glint: {
          color: ink,
          primary: circle,
          bloom: circle,
          dot: circle,
          scatter: [
            { ellipse: oval, roll: 0, opacity: 1 },
            { ellipse: oval, roll: 0, opacity: 1 },
          ],
        },
      },
      lash: {
        rise: points(6),
        wingX: size,
        wingY: size,
        outerWidth: 1,
        ink: { center: point, radius: range, main: ink, tip: ink },
        flicks: [
          [0.1, 0, -1, 1],
          [0.2, 0, -1, 1],
        ],
        sheen: { color: ink, width: 1, offset: point },
        bottom: { color: ink, width: 1, offsets: [point, point] },
        fold: { color: ink, width: 1, offsets: points(3) },
      },
    },
    brow: { at: point, curve: points(3), rgb: [1, 2, 3], width: range, lift: 1, arch: 1 },
    blush: {
      at: point,
      radius: 1,
      aspect: 1,
      glow: ink,
      glowEdge: ink,
      hatch: ink,
      hatches: [-1, 0, 1],
      line: [point, point],
      width: 1,
    },
    nose: { shine: oval, shineColor: ink, dot: circle, dotColor: ink },
    mouth: {
      at: point,
      shapes,
      line: ink,
      lineWidth: size,
      fill: ink,
      fillRect: rect,
      inner: [
        { color: ink, x: 0, bottomOffset: 0, rx: 1, ry: range },
        { color: ink, x: 0, bottomOffset: 0, rx: 1, ry: range },
      ],
      fang: { at: [0.2, 0.8], size: range, fill: ink, line: ink, width: 1 },
      tongue: { at: 0.5, radius: size, offset: 1, roll: 0, fill: ink, width: 1 },
    },
    tear: {
      at: point,
      dropY: 0,
      stream: size,
      dropSize: 1,
      width: 1,
      fill: ink,
      stroke: ink,
      highlight: ink,
    },
  },
  landmarks: {
    crown: point,
    mouth: point,
    chest: point,
    palm: point,
    palmRaise: point,
    hips: point,
    tail: point,
    feet: point,
    cloth: point,
    sleeveTrail: 1,
  },
  hit: { head: size, body: size, tail: size },
  attention: { eyeLine: 1, petRadius: 1, lookReach: 1, gazeReach: 1, wakeRadius: 1 },
  workStar: null,
};

// The catalog character lives outside the repository. Point this at its character JSON to verify it.
const externalCharacter = process.env.NODEX_MINI_PET_CHARACTER;
if (externalCharacter) {
  test("accepts the packaged character including all three arm poses", () => {
    const input: unknown = JSON.parse(readFileSync(externalCharacter, "utf8"));
    const character = parsePetCharacter(input);
    expect(
      character?.layers.flatMap((layer) => (layer.role === "armPosed" ? [layer.pose] : [])),
    ).toEqual(["pawL", "pawR", "wave"]);
  });
}

describe("character files", () => {
  test("accepts a character with no optional parts or work prop", () => {
    expect(parsePetCharacter(fixture)).toEqual(fixture);
  });

  const parsed = parsePetCharacter(fixture);
  if (!parsed) throw new Error("Invalid test character");

  const variants: [string, (character: PetCharacter) => unknown][] = [
    ["non-finite point", (c) => ({ ...c, ground: [0, Infinity] })],
    [
      "oversized face canvas",
      (c) => ({ ...c, face: { ...c.face, rect: { ...rect, width: 1e8 } } }),
    ],
    [
      "oversized grid",
      (c) => ({ ...c, layers: [{ ...c.layers[0], grid: [32, 33] }, c.layers[1]] }),
    ],
    ["too many layers", (c) => ({ ...c, layers: Array(51).fill(c.layers[0]) })],
    [
      "unknown role",
      (c) => ({ ...c, layers: [...c.layers, { ...faceLayer, name: "custom", role: "script" }] }),
    ],
    [
      "duplicate name",
      (c) => ({ ...c, layers: [c.layers[0], { ...c.layers[1], name: c.layers[0].name }] }),
    ],
    [
      "invalid colour",
      (c) => ({
        ...c,
        face: { ...c.face, nose: { ...c.face.nose, dotColor: "rgba(999, 0, 0, 0.5)" } },
      }),
    ],
    [
      "short mouth shape",
      (c) => ({
        ...c,
        face: {
          ...c.face,
          mouth: { ...c.face.mouth, shapes: { ...c.face.mouth.shapes, open: points(13) } },
        },
      }),
    ],
    [
      "reversed bend range",
      (c) => ({
        ...c,
        layers: [
          ...c.layers,
          { ...faceLayer, name: "back", role: "hairBack", hang: [2, 1], part: [1, 2], ripple: 10 },
        ],
      }),
    ],
    ["unknown data field", (c) => ({ ...c, code: "alert(1)" })],
  ];
  test.each(variants)("rejects %s", (_, variant) => {
    expect(parsePetCharacter(variant(parsed))).toBeNull();
  });
});

test("a stiff spring stays stable through a slow frame and then settles", () => {
  const spring = new Spring(0, 36, 0.65);
  spring.target = 1;
  const delayed = spring.step(0.5);
  expect(delayed).toBeCloseTo(1, 3);
  expect(spring.step(Infinity)).toBe(delayed);
  expect(spring.step(1e10)).toBeCloseTo(1, 6);
});

test("both trailing masses saturate smoothly after a hard yank", () => {
  const trail = new Trail({ limit: 40 });
  trail.step(0, 0);
  trail.step(10_000, 1 / 60);
  expect(trail.near).toBeCloseTo(-40);
  expect(trail.far).toBeCloseTo(-64);
  for (let i = 0; i < 240; i += 1) {
    trail.step(10_000, 1 / 60);
    expect(Math.abs(trail.near)).toBeLessThanOrEqual(40);
    expect(Math.abs(trail.far)).toBeLessThanOrEqual(64);
  }
  expect(trail.near).toBeCloseTo(0, 1);
  expect(trail.far).toBeCloseTo(0, 1);
});
