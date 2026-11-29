// The vector face: eyes, lashes, brows, blush, nose and mouth, drawn every frame from a small
// set of continuous parameters so that every expression change is a morph, never a swap.
//
// Coordinates are face-local: origin midway between the eyes, +x to the viewer's right,
// +y down, in base-illustration pixels. Each eye is drawn in its own mirrored frame whose
// +x points toward the nose, so one set of lid curves serves both eyes.

import {
  MOUTH_SHAPES,
  type FaceDesign,
  type IrisPalette,
  type Point,
  type Rectangle,
} from "./character";
import { clamp, lerp, smoothstep, TAU, type MutablePoint } from "./math";

type Eye = FaceDesign["eye"];
type Side = -1 | 1;
type Context = CanvasRenderingContext2D;
export type Face = ReturnType<typeof restFace>;
type DrawnFace = Face & { time: number };
export type MouthWeights = Record<(typeof MOUTH_SHAPES)[number], number>;

function fillRect(ctx: Context, { x, y, width, height }: Rectangle) {
  ctx.fillRect(x, y, width, height);
}

export function recordFor<K extends string, V>(
  keys: readonly K[],
  init: (key: K) => V,
): Record<K, V> {
  return Object.fromEntries(keys.map((key) => [key, init(key)])) as Record<K, V>;
}

export function restFace(design: FaceDesign) {
  const mouth: MouthWeights = recordFor(MOUTH_SHAPES, (name) => (name === "open" ? 1 : 0));
  return {
    gazeX: 0,
    gazeY: 0,
    openL: 1, // viewer-left eye
    openR: 1,
    smile: 0, // cheeks pushing the lids into happy arcs
    iris: 1, // iris scale; shrinks when startled
    slit: 1, // pupil width; narrows to a cat slit
    sparkle: 0, // highlights bloom into four-pointed stars
    squeeze: 0, // eyes scrunched into > <
    dizzy: 0, // spiral eyes
    browLift: 0,
    browTilt: 0, // + = inner ends down (cross), - = inner ends up (worried)
    blush: design.restBlush,
    tear: 0,
    tongue: 0,
    mouth,
  };
}

const mixPoints = (a: readonly Point[], b: readonly Point[], t: number): Point[] =>
  a.map((p, i) => [lerp(p[0], b[i][0], t), lerp(p[1], b[i][1], t)]);

/** Catmull-Rom through `points`, sampled to a polyline. */
function sample(points: readonly Point[], closed: boolean, perSegment = 8): Point[] {
  const out: Point[] = [];
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i += 1) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < perSegment; s += 1) {
      const t = s / perSegment;
      const square = t * t;
      const cube = square * t;
      out.push([
        0.5 *
          (2 * p1[0] +
            (p2[0] - p0[0]) * t +
            (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * square +
            (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * cube),
        0.5 *
          (2 * p1[1] +
            (p2[1] - p0[1]) * t +
            (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * square +
            (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * cube),
      ]);
    }
  }
  if (!closed) out.push(points[n - 1]);
  return out;
}

/** `count` knots spread evenly along the curve through `points`. */
function resample(points: readonly Point[], count: number) {
  const line = sample(points, false);
  return Array.from(
    { length: count },
    (_, i) => line[Math.round((i / (count - 1)) * (line.length - 1))],
  );
}

function trace(ctx: Context, polyline: readonly Point[], move = true) {
  polyline.forEach(([x, y], i) => (i === 0 && move ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function star(ctx: Context, x: number, y: number, radius: number, pinch = 0.34) {
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const r = i % 2 === 0 ? radius : radius * pinch;
    const a = (i / 8) * TAU - Math.PI / 2;
    ctx[i === 0 ? "moveTo" : "lineTo"](x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  ctx.closePath();
}

function eyeGeometry(open: number, smile: number, eye: Eye) {
  const closed = mixPoints(eye.closed, eye.closedSmile, smile);
  const wide = Math.max(0, open - 1);
  const upperOpen = eye.upper.map(([x, y]): Point => [x, y * (1 + wide * 0.35) - smile * 2]);
  const lowerOpen = eye.lower.map(([x, y], i): Point => [
    x,
    y * (1 + wide * 0.12) - smile * eye.smileLower[i],
  ]);
  const amount = smoothstep(0, 1, clamp(open, 0, 1));
  const upperKnots = mixPoints(closed, upperOpen, amount);
  const lowerKnots = mixPoints(
    resample(closed, lowerOpen.length),
    lowerOpen,
    clamp(amount * 1.7, 0, 1),
  );
  return { upper: sample(upperKnots, false), lower: sample(lowerKnots, false), upperKnots, amount };
}

function drawIris(
  ctx: Context,
  palette: IrisPalette,
  face: Face,
  mirror: Side,
  open: number,
  iris: Eye["iris"],
) {
  const scale = Math.max(0.05, face.iris);
  const cx = face.gazeX * iris.gaze[0] + mirror * iris.center[0];
  const cy = iris.center[1] + face.gazeY * iris.gaze[1] + lerp(4, 0, clamp(open, 0, 1));
  const rx = iris.radius[0] * scale;
  const ry = iris.radius[1] * scale;

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
  ctx.clip();

  // `nose` points toward the nose: the light comes from below on that side.
  const nose = mirror;
  const ellipse = ([x, y, radiusX, radiusY]: IrisPalette["bowl"], grow = 0) => {
    ctx.beginPath();
    ctx.ellipse(
      cx + nose * x * scale,
      cy + y * scale,
      Math.max(0.01, radiusX + grow) * scale,
      Math.max(0.01, radiusY + grow) * scale,
      0,
      0,
      TAU,
    );
  };

  // Sky reflected across the top, down to a scalloped arc.
  ctx.fillStyle = palette.sky;
  ctx.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
  ctx.fillStyle = palette.dark;
  ellipse(palette.shade);
  ctx.fill();
  ctx.fillStyle = palette.sky;
  const [shadeX, shadeY, shadeRx, shadeRy] = palette.shade;
  ctx.beginPath();
  for (let angle = -0.9 * Math.PI; angle <= -0.1 * Math.PI; angle += 0.16 * Math.PI) {
    const x = cx + (nose * shadeX + Math.cos(angle) * shadeRx) * scale;
    const y = cy + (shadeY + Math.sin(angle) * shadeRy) * scale;
    ctx.moveTo(x + iris.scallop * scale, y);
    ctx.arc(x, y, iris.scallop * scale, 0, TAU);
  }
  ctx.fill();

  // The lit bowl: its rim is an arc, with a band of deeper colour just inside the shadow.
  ctx.fillStyle = palette.edge;
  ellipse(palette.bowl, iris.bowlRim);
  ctx.fill();
  ctx.fillStyle = palette.mid;
  ellipse(palette.bowl);
  ctx.fill();
  ctx.strokeStyle = palette.ring2;
  ctx.globalAlpha = 0.4;
  ctx.lineWidth = iris.bowlLine;
  ellipse(palette.bowl, -iris.bowlBand);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.petal;
  ctx.beginPath();
  ctx.ellipse(cx + nose * iris.petalInset * scale, cy + ry * 0.76, rx * 0.56, ry * 0.31, 0, 0, TAU);
  ctx.fill();

  const lidShade = ctx.createLinearGradient(0, cy - ry, 0, cy - ry * 0.55);
  lidShade.addColorStop(0, iris.shadeColors[0]);
  lidShade.addColorStop(1, iris.shadeColors[1]);
  ctx.fillStyle = lidShade;
  ctx.fillRect(cx - rx, cy - ry, rx * 2, ry);

  const pupilX = cx + mirror * iris.pupil.offset[0];
  const pupilW = lerp(...iris.pupil.width, clamp(face.slit, 0, 1.6)) * scale;
  const pupilH = lerp(...iris.pupil.height, clamp(face.slit, 0, 1)) * scale;
  ctx.fillStyle = palette.pupil;
  ctx.beginPath();
  ctx.ellipse(pupilX, cy + iris.pupil.offset[1], pupilW, pupilH, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = iris.rimWidth;
  ctx.strokeStyle = palette.ring;
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.max(0.01, rx - 1.2), Math.max(0.01, ry - 1.2), 0, 0, TAU);
  ctx.stroke();

  // Highlights lag the iris a little, which reads as a wet, rounded surface. They are lit
  // from the same side in both eyes, so they are placed in screen space, not mirrored.
  const hx = cx * 0.72 + mirror * 3.5;
  const hy = cy * 0.72;
  const { glint } = iris;
  const [mainX, mainY, mainSize] = glint.primary;
  const [bloomX, bloomY, bloomSize] = glint.bloom;
  const [dotX, dotY, dotSize] = glint.dot;
  ctx.fillStyle = glint.color;
  const bloom = clamp(face.sparkle, 0, 1);
  if (bloom > 0.02) {
    star(
      ctx,
      hx + mainX,
      hy + (mainY + 0.5) * scale,
      lerp(mainSize, mainSize + 8, bloom) * scale,
      lerp(0.8, 0.3, bloom),
    );
    ctx.fill();
    star(ctx, hx + mirror * bloomX, hy + bloomY, bloomSize * bloom * scale, 0.3);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(hx + mainX, hy + mainY * scale, mainSize * scale, 0, TAU);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(hx + dotX, hy + dotY * scale, dotSize * scale, 0, TAU);
  ctx.fill();
  for (const {
    ellipse: [x, y, radiusX, radiusY],
    roll,
    opacity,
  } of glint.scatter) {
    ctx.globalAlpha = opacity;
    ctx.beginPath();
    ctx.ellipse(
      cx + mirror * x * scale,
      cy + y * scale,
      radiusX * scale,
      radiusY * scale,
      roll * mirror,
      0,
      TAU,
    );
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** The lash mass: a heavy band over the eye that wraps the outer corner and tails off below. */
function drawLashes(
  ctx: Context,
  geometry: ReturnType<typeof eyeGeometry>,
  open: number,
  lash: Eye["lash"],
) {
  const { upper, lower, upperKnots, amount } = geometry;
  const weight = lerp(0.72, 1, amount);
  const crest = sample(
    upperKnots.map(([x, y], i): Point => [
      x + lash.rise[i][0] * lerp(0.6, 1, amount),
      y + lash.rise[i][1] * weight * (i === 0 ? 1 : lerp(0.62, 1, amount)),
    ]),
    false,
  );
  const corner = upperKnots[0];
  const wing = [corner[0] - lerp(...lash.wingX, amount), corner[1] + lerp(...lash.wingY, amount)];

  // The tail runs down the outer side of the lower lid, thick at the corner, to nothing.
  const tailLength = Math.round(lower.length * 0.34);
  const visible = clamp(open * 2.2, 0, 1);
  const tail = lower.slice(0, tailLength + 1);
  const outside = tail
    .map(([x, y], i): Point => {
      const [px, py] = tail[Math.max(0, i - 1)];
      const [nx, ny] = tail[Math.min(tailLength, i + 1)];
      const length = Math.hypot(nx - px, ny - py) || 1;
      const thick = lash.outerWidth * visible * (1 - i / tailLength) ** 1.25;
      return [x - ((ny - py) / length) * thick, y + ((nx - px) / length) * thick];
    })
    .reverse();

  // Ink that warms to red-brown toward the wing tip and down the tail.
  const ink = ctx.createRadialGradient(
    ...lash.ink.center,
    lash.ink.radius[0],
    ...lash.ink.center,
    lash.ink.radius[1],
  );
  ink.addColorStop(0, lash.ink.main);
  ink.addColorStop(0.5, lash.ink.main);
  ink.addColorStop(1, lash.ink.tip);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(wing[0], wing[1]);
  trace(ctx, crest, false);
  trace(ctx, [...upper].reverse(), false);
  if (visible > 0.01) {
    trace(ctx, tail, false);
    trace(ctx, outside, false);
  }
  ctx.closePath();
  ctx.fill();

  // Two flicks standing up from the outer half.
  for (const [at, dx, dy, base] of lash.flicks) {
    const i = Math.round(at * (crest.length - 1));
    const [x, y] = crest[i];
    const [nx, ny] = crest[Math.min(crest.length - 1, i + base)];
    ctx.beginPath();
    ctx.moveTo(x - 2, y + 5);
    ctx.lineTo(x + dx * weight, y + dy * weight);
    ctx.lineTo(nx, ny + 5);
    ctx.closePath();
    ctx.fill();
  }

  // A cool sheen along the heaviest part of the band.
  ctx.save();
  ctx.globalAlpha *= 0.34 * amount;
  ctx.strokeStyle = lash.sheen.color;
  ctx.lineWidth = lash.sheen.width;
  ctx.lineCap = "round";
  ctx.beginPath();
  trace(
    ctx,
    crest
      .slice(Math.round(crest.length * 0.3), Math.round(crest.length * 0.42))
      .map(([x, y]) => [x + lash.sheen.offset[0], y + lash.sheen.offset[1]]),
  );
  ctx.stroke();
  ctx.restore();

  if (visible <= 0.01) return;
  // Two small lashes at the outer bottom. The lower lid itself has no line: the iris
  // rests on it, and the white simply meets the skin.
  ctx.save();
  ctx.globalAlpha *= visible;
  ctx.lineCap = "round";
  ctx.strokeStyle = lash.bottom.color;
  ctx.lineWidth = lash.bottom.width;
  for (const at of [0.42, 0.47]) {
    const [x, y] = lower[Math.round(at * (lower.length - 1))];
    ctx.beginPath();
    const [from, to] = lash.bottom.offsets;
    ctx.moveTo(x + from[0], y + from[1]);
    ctx.lineTo(x + to[0], y + to[1]);
    ctx.stroke();
  }
  // The fold of the lid, a soft line riding above the band.
  ctx.globalAlpha *= amount;
  ctx.strokeStyle = lash.fold.color;
  ctx.lineWidth = lash.fold.width;
  ctx.beginPath();
  trace(
    ctx,
    sample(
      upperKnots
        .slice(2, 5)
        .map(([x, y], i) => [x + lash.fold.offsets[i][0], y + lash.fold.offsets[i][1]]),
      false,
    ),
  );
  ctx.stroke();
  ctx.restore();
}

function drawEye(ctx: Context, face: DrawnFace, side: Side, eye: Eye) {
  const mirror = side < 0 ? 1 : -1;
  const open = (side < 0 ? face.openL : face.openR) * (1 - Math.max(face.squeeze, face.dizzy));
  const hidden = Math.max(face.squeeze, face.dizzy);
  const geometry = eyeGeometry(open, face.smile, eye);

  ctx.save();
  ctx.translate(side * eye.spacing, 0);
  ctx.scale(mirror, 1);

  if (hidden < 0.98) {
    ctx.save();
    ctx.globalAlpha = 1 - smoothstep(0.6, 1, hidden);
    if (geometry.amount > 0.02) {
      ctx.save();
      ctx.beginPath();
      trace(ctx, geometry.upper);
      trace(ctx, [...geometry.lower].reverse(), false);
      ctx.closePath();
      ctx.clip();
      const white = ctx.createLinearGradient(...eye.white.gradient);
      white.addColorStop(0, eye.white.stops[0]);
      white.addColorStop(0.6, eye.white.stops[1]);
      white.addColorStop(0.74, eye.white.stops[2]);
      white.addColorStop(0.9, eye.white.stops[3]);
      ctx.fillStyle = white;
      fillRect(ctx, eye.white.fill);
      ctx.scale(mirror, 1);
      drawIris(ctx, side < 0 ? eye.iris.left : eye.iris.right, face, mirror, open, eye.iris);
      ctx.restore();
    }
    drawLashes(ctx, geometry, open, eye.lash);
    ctx.restore();
  }

  if (hidden > 0.02) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = eye.lash.ink.main;
    if (face.squeeze > 0.02) {
      ctx.globalAlpha = smoothstep(0.3, 0.9, face.squeeze);
      ctx.lineWidth = eye.squeezeWidth;
      ctx.beginPath();
      trace(ctx, eye.squeeze);
      ctx.stroke();
    }
    if (face.dizzy > 0.02) {
      ctx.globalAlpha = smoothstep(0.3, 0.9, face.dizzy);
      ctx.strokeStyle = side < 0 ? eye.iris.left.spiral : eye.iris.right.spiral;
      ctx.lineWidth = eye.spiral.width;
      ctx.beginPath();
      const spin = face.time * 5 * mirror;
      for (let i = 0; i <= 60; i += 1) {
        const a = (i / 60) * TAU * 2.6 + spin;
        const r = 2 + (i / 60) * eye.spiral.radius;
        ctx[i === 0 ? "moveTo" : "lineTo"](
          eye.spiral.center[0] + Math.cos(a) * r,
          eye.spiral.center[1] + Math.sin(a) * r * 0.95,
        );
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Brows hide under the fringe at rest and ink themselves in as they start to act.
function drawBrow(ctx: Context, face: Face, side: Side, brow: FaceDesign["brow"]) {
  const emphasis = clamp(Math.abs(face.browTilt) + Math.max(0, face.browLift - 0.3) * 0.9, 0, 1);
  if (emphasis < 0.03) return;
  const mirror = side < 0 ? 1 : -1;
  ctx.save();
  ctx.translate(side * brow.at[0], brow.at[1] - face.browLift * brow.lift);
  ctx.scale(mirror, 1);
  ctx.rotate(face.browTilt * 0.42);
  ctx.strokeStyle = `rgba(${brow.rgb.join(", ")}, ${0.9 * emphasis})`;
  ctx.lineWidth = lerp(...brow.width, emphasis);
  ctx.lineCap = "round";
  ctx.beginPath();
  const [from, control, to] = brow.curve;
  ctx.moveTo(...from);
  ctx.quadraticCurveTo(control[0], control[1] - face.browLift * brow.arch, ...to);
  ctx.stroke();
  ctx.restore();
}

function drawBlush(ctx: Context, face: Face, blush: FaceDesign["blush"]) {
  if (face.blush <= 0.01) return;
  for (const side of [-1, 1]) {
    const x = side * blush.at[0];
    const y = blush.at[1];
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, blush.aspect);
    const { radius } = blush;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    glow.addColorStop(0, blush.glow);
    glow.addColorStop(1, blush.glowEdge);
    ctx.fillStyle = glow;
    ctx.globalAlpha *= Math.min(1, face.blush / 1.5);
    ctx.fillRect(-radius, -radius, 2 * radius, 2 * radius);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha *= Math.min(1, face.blush / 1.4);
    ctx.strokeStyle = blush.hatch;
    ctx.lineWidth = blush.width;
    ctx.lineCap = "round";
    ctx.beginPath();
    const [from, to] = blush.line;
    for (const offset of blush.hatches) {
      ctx.moveTo(x + offset + from[0], y + from[1]);
      ctx.lineTo(x + offset + to[0], y + to[1]);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function mouthOutline(face: Face, shapes: FaceDesign["mouth"]["shapes"]): readonly Point[] {
  let total = 0;
  const points = shapes.open.map((): MutablePoint => [0, 0]);
  for (const name of MOUTH_SHAPES) {
    const weight = Math.max(0, face.mouth[name]);
    if (weight === 0) continue;
    total += weight;
    shapes[name].forEach(([x, y], i) => {
      points[i][0] += x * weight;
      points[i][1] += y * weight;
    });
  }
  if (total === 0) return shapes.flat;
  return points.map(([x, y]) => [x / total, y / total]);
}

function drawMouth(ctx: Context, face: Face, mouth: FaceDesign["mouth"]) {
  const knots = mouthOutline(face, mouth.shapes);
  let gap = 0;
  for (let i = 0; i < 7; i += 1) gap += knots[13 - i][1] - knots[i][1];
  const openness = smoothstep(1.5, 7, gap / 7);
  const outline = sample(knots, true, 6);
  const upperLip = sample(knots.slice(0, 7), false, 6);

  ctx.save();
  ctx.translate(...mouth.at);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (openness > 0.01) {
    ctx.save();
    ctx.beginPath();
    trace(ctx, outline);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = mouth.fill;
    fillRect(ctx, mouth.fillRect);
    const bottom = Math.max(...knots.map((p) => p[1]));
    for (const { color, x, bottomOffset, rx, ry } of mouth.inner) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, bottom + bottomOffset, rx, lerp(...ry, openness), 0, 0, TAU);
      ctx.fill();
    }
    // Fangs hang from the upper lip; the second one only shows when she hisses.
    const hiss =
      face.mouth.hiss /
      Math.max(
        0.001,
        MOUTH_SHAPES.reduce((sum, name) => sum + Math.max(0, face.mouth[name]), 0),
      );
    for (const [at, amount] of [
      [mouth.fang.at[0], 1],
      [mouth.fang.at[1], hiss],
    ]) {
      if (amount < 0.05) continue;
      const [fx, fy] = upperLip[Math.round(at * (upperLip.length - 1))];
      const size = lerp(...mouth.fang.size, openness) * amount;
      ctx.fillStyle = mouth.fang.fill;
      ctx.strokeStyle = mouth.fang.line;
      ctx.lineWidth = mouth.fang.width;
      ctx.beginPath();
      ctx.moveTo(fx - size * 0.62, fy - 1);
      ctx.lineTo(fx + size * 0.62, fy - 1);
      ctx.lineTo(fx + size * 0.12, fy + size * 1.15);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.strokeStyle = mouth.line;
  ctx.lineWidth = lerp(...mouth.lineWidth, openness);
  ctx.beginPath();
  trace(ctx, outline);
  ctx.closePath();
  ctx.stroke();

  if (face.tongue > 0.03) {
    const [tx, ty] = upperLip[Math.round(mouth.tongue.at * (upperLip.length - 1))];
    ctx.fillStyle = mouth.tongue.fill;
    ctx.strokeStyle = mouth.line;
    ctx.lineWidth = mouth.tongue.width;
    ctx.beginPath();
    ctx.ellipse(
      tx,
      ty + mouth.tongue.offset * face.tongue,
      mouth.tongue.radius[0],
      mouth.tongue.radius[1] * face.tongue,
      mouth.tongue.roll,
      0,
      Math.PI,
    );
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawTears(ctx: Context, face: DrawnFace, tear: FaceDesign["tear"]) {
  if (face.tear <= 0.02) return;
  const welling = Math.min(1, face.tear * 1.6);
  const running = smoothstep(0.55, 1, face.tear);
  for (const side of [-1, 1]) {
    const x = side * tear.at[0];
    ctx.fillStyle = tear.fill;
    ctx.strokeStyle = tear.stroke;
    ctx.lineWidth = tear.width;
    if (running > 0.02) {
      // A ribbon down the cheek, wobbling as it runs.
      const length = tear.stream[1] * running;
      const wave = (y: number) => Math.sin(y * 0.11 - face.time * 6 + side) * 2.2;
      ctx.beginPath();
      for (let y = 0; y <= length; y += 6) ctx.lineTo(x - tear.stream[0] + wave(y), tear.at[1] + y);
      ctx.quadraticCurveTo(
        x + wave(length),
        tear.at[1] + length + 9,
        x + tear.stream[0] + wave(length),
        tear.at[1] + length,
      );
      for (let y = length; y >= 0; y -= 6) ctx.lineTo(x + tear.stream[0] + wave(y), tear.at[1] + y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    const size = tear.dropSize * welling;
    const wobble = Math.sin(face.time * 7 + side) * 1.1;
    ctx.beginPath();
    ctx.ellipse(x, tear.dropY + wobble, size, size * 0.8, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = tear.highlight;
    ctx.beginPath();
    ctx.arc(x - size * 0.3, tear.dropY - size * 0.28 + wobble, size * 0.24, 0, TAU);
    ctx.fill();
  }
}

/**
 * Draws one pass of the face. "under" is what the fringe may fall across: blush, nose and
 * mouth. "over" is what the illustration inks on top of the hair: the whole of each eye,
 * the brows, and tears.
 */
export function drawFace(
  ctx: Context,
  face: DrawnFace,
  design: FaceDesign,
  pass: "under" | "over",
) {
  if (pass === "under") {
    drawBlush(ctx, face, design.blush);
    ctx.fillStyle = design.nose.shineColor;
    ctx.beginPath();
    ctx.ellipse(...design.nose.shine, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = design.nose.dotColor;
    ctx.beginPath();
    ctx.arc(...design.nose.dot, 0, TAU);
    ctx.fill();
    drawMouth(ctx, face, design.mouth);
    return;
  }
  for (const side of [-1, 1] as const) drawEye(ctx, face, side, design.eye);
  drawTears(ctx, face, design.tear);
  for (const side of [-1, 1] as const) drawBrow(ctx, face, side, design.brow);
}
