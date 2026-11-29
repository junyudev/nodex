// A grid vertex goes rest -> layer bend -> head turn -> root pose.
// Left and right always mean the viewer's left and right.

import type { HeadRide, Layer, PetCharacter, Point } from "./character";
import type { Grid } from "./gl";
import { clamp, lerp, rotateAbout, smoothstep, type MutablePoint } from "./math";

type Lag = { near: number; far: number };
type Bend<R extends Layer["role"]> = Extract<Layer, { role: R }>;

export type Pose = ReturnType<typeof restPose>;
export type RigState = {
  pose: Pose;
  time: number;
  plumb: number;
  tailPhase: number;
  tailSwing: number;
  sinYaw: number;
  cosYaw: number;
  sinPitch: number;
  cosPitch: number;
} & Record<
  | "hairL"
  | "hairR"
  | "hairY"
  | "tail"
  | "skirt"
  | "skirtY"
  | "bunY"
  | "fringe"
  | "lockL"
  | "lockR"
  | "ahoge"
  | "ahogeY"
  | "charm"
  | "legs"
  | "sleeveL"
  | "sleeveR"
  | "sleeveY"
  | "earTrailL"
  | "earTrailR"
  | "earY",
  Lag
>;

/** The pose channels the brain drives. Angles are radians, lengths are pixels. */
export function restPose() {
  return {
    headYaw: 0, // + turns toward the viewer's right
    headPitch: 0, // + looks down
    headRoll: 0, // + tilts clockwise
    headX: 0,
    headY: 0,
    twist: 0, // torso following the head
    sway: 0, // weight shift, as a shear from the feet up
    lean: 0, // whole body tipping about the feet
    swing: 0, // whole body swinging from the grip while held
    lift: 0, // height off the ground
    stretch: 0, // + tall and thin, - squashed
    armL: 0, // raise, + outward and up
    armR: 0,
    legL: 0, // + kicks outward
    legR: 0,
    tuck: 0, // legs drawn up
    earL: 0, // + perks inward and up, - droops outward
    earR: 0,
    earFlat: 0,
    tailLift: 0,
    tailCurl: 0,
    tailPuff: 0,
    breath: 0,
  };
}

function bendAbout(point: MutablePoint, pivot: Point, angle: number) {
  if (angle !== 0) rotateAbout(point, pivot, angle);
}

/** Free-hanging strands: lag behind the anchor, more toward the tips. */
function hang(point: MutablePoint, [top, bottom]: Point, trail: Lag, gain = 1) {
  const t = clamp((point[1] - top) / (bottom - top), 0, 1.25);
  if (t <= 0) return 0;
  point[0] += (trail.near * t * 0.55 + trail.far * t * t * 0.75) * gain;
  return t;
}

function hairBack(point: MutablePoint, s: RigState, spec: Bend<"hairBack">) {
  // The two sides swing on their own trails so they never move as one board.
  const side = smoothstep(...spec.part, point[0]);
  const trail = {
    near: lerp(s.hairL.near, s.hairR.near, side),
    far: lerp(s.hairL.far, s.hairR.far, side),
  };
  const t = hang(point, spec.hang, trail);
  if (t > 0) {
    point[0] += Math.tan(s.plumb) * (point[1] - spec.hang[0]) * Math.min(1, t * 1.4);
    point[1] += s.hairY.near * t * 0.5 + s.hairY.far * t * t * 0.4;
    // A slow ripple travelling down the waves.
    point[0] += Math.sin(s.time * 1.5 - point[1] / spec.ripple + side * 2.4) * 5 * t;
  }
}

function tail(point: MutablePoint, s: RigState, spec: Bend<"tail">) {
  const dx = point[0] - spec.pivot[0];
  const dy = point[1] - spec.pivot[1];
  const d = clamp(Math.hypot(dx, dy) / spec.reach, 0, 1.2);
  const wave = Math.sin(s.tailPhase - d * 2.4) * s.tailSwing * d;
  const lag = ((s.tail.near * d + s.tail.far * d * d) / spec.reach) * 0.9;
  const angle =
    s.pose.tailLift * (0.35 + 0.65 * d) + s.pose.tailCurl * d * d * 1.6 + wave + lag + s.plumb * d;
  // Bristled fur: the tail fattens about its own centreline.
  if (s.pose.tailPuff > 0.01) {
    const [axisX, axisY] = spec.axis;
    const along = dx * axisX + dy * axisY;
    const cx = spec.pivot[0] + axisX * along;
    const cy = spec.pivot[1] + axisY * along;
    const puff = 1 + s.pose.tailPuff * 0.34 * smoothstep(0.05, 0.4, d);
    point[0] = cx + (point[0] - cx) * puff;
    point[1] = cy + (point[1] - cy) * puff;
  }
  bendAbout(point, spec.pivot, angle);
}

function body(point: MutablePoint, s: RigState, spec: Bend<"body">) {
  const [x, y] = point;
  const chest = 1 - smoothstep(...spec.chest, y);
  point[1] -= s.pose.breath * 2.6 * chest;
  point[0] = spec.center + (x - spec.center) * (1 + s.pose.breath * 0.014 * chest);
  // The torso is a shallow cylinder: turning slides its front across.
  const bulge = Math.max(0, 1 - ((x - spec.center) / spec.radius) ** 2);
  point[0] += Math.sin(s.pose.twist) * 46 * bulge * (1 - smoothstep(...spec.twist, y) * 0.5);
  const hem = smoothstep(...spec.hem, y);
  if (hem > 0) {
    point[0] +=
      (s.skirt.near * 0.4 + s.skirt.far * 0.5) * hem * hem +
      Math.tan(s.plumb) * (y - spec.hem[0]) * hem;
    point[1] += s.skirtY.near * 0.5 * hem;
    point[0] =
      spec.center + (point[0] - spec.center) * (1 + Math.abs(s.skirtY.near) * 0.0016 * hem);
  }
}

function hairFront(point: MutablePoint, s: RigState, spec: Bend<"hairFront">) {
  // Fringe tips flutter a little; the two side locks hang free below the cheeks.
  const [x, y] = point;
  const [top, middle, bottom] = spec.fringe;
  const fringe = smoothstep(top, middle, y) * (1 - smoothstep(middle, bottom, y));
  point[0] += s.fringe.near * 0.16 * fringe;
  const outer = Math.abs(x - spec.part) > spec.lockWidth ? 1 : 0;
  const trail = x < spec.part ? s.lockL : s.lockR;
  const t = hang(point, spec.hang, trail, outer);
  if (t > 0 && outer) {
    point[0] += Math.tan(s.plumb) * (y - spec.hang[0]) * Math.min(1, t * 1.5);
    point[1] += s.hairY.near * 0.3 * t;
  }
}

function ahoge(point: MutablePoint, s: RigState, spec: Bend<"ahoge">) {
  const d = clamp(
    Math.hypot(point[0] - spec.pivot[0], point[1] - spec.pivot[1]) / spec.reach,
    0,
    1.2,
  );
  bendAbout(
    point,
    spec.pivot,
    ((s.ahoge.near * d + s.ahoge.far * d * d) / spec.reach) * 1.5 + s.plumb * d,
  );
  point[1] += s.ahogeY.near * 0.5 * d;
}

function hairpin(point: MutablePoint, s: RigState, spec: Bend<"hairpin">) {
  if (point[1] > spec.pivot[1]) {
    const t = smoothstep(spec.pivot[1], spec.pivot[1] + spec.transition, point[1]);
    bendAbout(point, spec.pivot, (s.charm.near / spec.reach + s.plumb) * t);
  }
}

function leg(point: MutablePoint, s: RigState, spec: Bend<"leg">) {
  const { pivot: hip, side } = spec;
  const sign = side === "left" ? 1 : -1;
  const below = smoothstep(...spec.bend, point[1]);
  point[1] -= s.pose.tuck * 46 * below * smoothstep(...spec.tuck, point[1]);
  const kick = side === "left" ? s.pose.legL : s.pose.legR;
  bendAbout(point, hip, (sign * kick + (s.legs.near / spec.reach) * 0.9 + s.plumb * 0.8) * below);
}

function arm(point: MutablePoint, s: RigState, spec: Bend<"arm" | "armPosed">) {
  const { pivot: shoulder, side, reach } = spec;
  const sign = side === "left" ? 1 : -1;
  const raise = side === "left" ? s.pose.armL : s.pose.armR;
  const trail = side === "left" ? s.sleeveL : s.sleeveR;
  const d = clamp(Math.hypot(point[0] - shoulder[0], point[1] - shoulder[1]) / reach, 0, 1.2);
  // The arm swings from the shoulder as one piece, so the drawing never shears. Only the
  // open end of the sleeve gets a little cloth of its own.
  const hem = smoothstep(...spec.hem, d);
  const swing = clamp(trail.near / reach, -0.45, 0.45) + s.plumb * 0.85;
  const cloth = clamp((trail.far - trail.near) / reach, -0.12, 0.12) * hem;
  bendAbout(point, shoulder, sign * raise + swing + cloth);
  point[1] -= s.pose.breath * 1.8 + s.sleeveY.near * 0.12 * hem;
}

function ear(point: MutablePoint, s: RigState, spec: Bend<"ear">) {
  const { pivot: base, side, reach } = spec;
  const sign = side === "left" ? 1 : -1;
  const perk = side === "left" ? s.pose.earL : s.pose.earR;
  const trail = side === "left" ? s.earTrailL : s.earTrailR;
  const d = clamp(Math.hypot(point[0] - base[0], point[1] - base[1]) / reach, 0, 1.2);
  const flat = s.pose.earFlat;
  // Flattening folds the ear outward and down, like a cat that has had enough.
  point[1] = base[1] + (point[1] - base[1]) * (1 - flat * 0.3 * d);
  bendAbout(
    point,
    base,
    sign * (perk * 0.5 - flat * 0.95) * (0.35 + 0.65 * d) + (trail.near / reach) * d * 1.3,
  );
  point[1] += s.earY.near * 0.2 * d;
}

/**
 * Depth lets the fringe, face and back hair slide past each other as the head turns.
 * A fade hands long layers back to the body below.
 */
function applyHead(
  point: MutablePoint,
  restY: number,
  spec: HeadRide,
  s: RigState,
  head: PetCharacter["head"],
) {
  const lx = point[0] - head.center[0];
  const ly = point[1] - head.center[1];
  const q = (lx / head.radius[0]) ** 2 + (ly / head.radius[1]) ** 2;
  const z = spec.offset + spec.depth * head.depth * Math.max(0, 1 - q);
  const turned: MutablePoint = [
    head.center[0] + lx * s.cosYaw + z * s.sinYaw + s.pose.headX + s.sinYaw * head.yawSlide,
    head.center[1] + ly * s.cosPitch + z * s.sinPitch + s.pose.headY - s.pose.breath * 3.2,
  ];
  rotateAbout(turned, head.neck, s.pose.headRoll);
  const weight = spec.fade ? 1 - smoothstep(spec.fade[0], spec.fade[1], restY) : 1;
  point[0] = lerp(point[0], turned[0], weight);
  point[1] = lerp(point[1], turned[1], weight);
}

function applyRoot(point: MutablePoint, s: RigState, { ground, grip }: PetCharacter) {
  const { pose } = s;
  // Weight shift: a shear that leaves the feet planted.
  point[0] += pose.sway * (ground[1] - point[1]);
  point[0] = ground[0] + (point[0] - ground[0]) * (1 - pose.stretch * 0.55);
  point[1] = ground[1] + (point[1] - ground[1]) * (1 + pose.stretch);
  bendAbout(point, ground, pose.lean);
  bendAbout(point, grip, pose.swing);
  point[1] -= pose.lift;
}

function bend(point: MutablePoint, s: RigState, layer: Layer) {
  switch (layer.role) {
    case "hairBack":
      return hairBack(point, s, layer);
    case "tail":
      return tail(point, s, layer);
    case "leg":
      return leg(point, s, layer);
    case "body":
      return body(point, s, layer);
    case "arm":
    case "armPosed":
      return arm(point, s, layer);
    case "bun":
      point[1] += s.bunY[layer.trail] * layer.gain;
      return;
    case "ear":
      return ear(point, s, layer);
    case "hairFront":
      return hairFront(point, s, layer);
    case "ahoge":
      return ahoge(point, s, layer);
    case "hairpin":
      return hairpin(point, s, layer);
    default:
      return;
  }
}

/** Moves every vertex of a layer in the current pose. */
export function deform(layer: Layer, { rest, positions }: Grid, s: RigState, char: PetCharacter) {
  const point: MutablePoint = [0, 0];
  for (let i = 0; i < rest.length; i += 2) {
    point[0] = rest[i];
    point[1] = rest[i + 1];
    bend(point, s, layer);
    if (layer.head) applyHead(point, rest[i + 1], layer.head, s, char.head);
    applyRoot(point, s, char);
    positions[i] = point[0];
    positions[i + 1] = point[1];
  }
}

/** Where a rest-space point on the head ends up, for anchoring effects and physics. */
export function headPoint(rest: Point, s: RigState, char: PetCharacter, depth = 1): Point {
  const point: MutablePoint = [...rest];
  applyHead(point, rest[1], { depth, offset: 0, fade: null }, s, char.head);
  applyRoot(point, s, char);
  return point;
}

export function bodyPoint(rest: Point, s: RigState, char: PetCharacter): Point {
  const point: MutablePoint = [...rest];
  applyRoot(point, s, char);
  return point;
}
