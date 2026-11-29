import type { Point } from "./character";

export type MutablePoint = [number, number];

export const TAU = Math.PI * 2;
export const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (lo: number, hi: number, value: number) => {
  const t = clamp((value - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
export const pick = <T>(list: readonly [T, ...T[]]): T =>
  list[Math.floor(Math.random() * list.length)];
export const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** Rotates `point` about `pivot` in place. */
export function rotateAbout(point: MutablePoint, pivot: Point, angle: number) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const x = point[0] - pivot[0];
  const y = point[1] - pivot[1];
  point[0] = pivot[0] + x * cos - y * sin;
  point[1] = pivot[1] + x * sin + y * cos;
}

/** A value that chases its target like a damped spring. */
export class Spring {
  value: number;
  velocity = 0;
  target: number;
  private readonly frequency: number;
  private readonly damping: number;

  constructor(value = 0, frequency = 8, damping = 1) {
    this.value = value;
    this.target = value;
    this.frequency = frequency;
    this.damping = damping;
  }

  step(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) return this.value;
    dt = Math.min(dt, 1);
    // Sub-step so stiff channels stay stable at any frame rate.
    const w = this.frequency;
    const steps = Math.max(1, Math.ceil((w * dt) / 0.3));
    const h = dt / steps;
    for (let i = 0; i < steps; i += 1) {
      this.velocity +=
        (w * w * (this.target - this.value) - 2 * this.damping * w * this.velocity) * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
}

/**
 * Two masses trailing an anchor, the second softer than the first. `near` and `far` are
 * how far each lags the anchor: a strand bent by them swings, overshoots and settles.
 */
export class Trail {
  private readonly frequency: number;
  private readonly damping: number;
  private readonly slack: number;
  private readonly limit: number;
  private a = 0;
  private av = 0;
  private b = 0;
  private bv = 0;
  private initialized = false;
  near = 0;
  far = 0;

  constructor({ frequency = 3, damping = 0.35, slack = 0.6, limit = 160 } = {}) {
    this.frequency = frequency;
    this.damping = damping;
    this.slack = slack;
    this.limit = limit;
  }

  step(anchor: number, dt: number) {
    if (!Number.isFinite(anchor) || !Number.isFinite(dt) || dt < 0) return;
    dt = Math.min(dt, 1 / 30);
    if (!this.initialized) {
      this.initialized = true;
      this.a = anchor;
      this.b = anchor;
    }
    const w1 = this.frequency * TAU;
    const w2 = w1 * this.slack;
    this.av += (w1 * w1 * (anchor - this.a) - 2 * this.damping * w1 * this.av) * dt;
    this.a += this.av * dt;
    this.bv += (w2 * w2 * (this.a - this.b) - 2 * this.damping * w2 * this.bv) * dt;
    this.b += this.bv * dt;
    // Saturate smoothly: a hard yank bends a strand far, never without bound.
    this.near = Math.tanh((this.a - anchor) / this.limit) * this.limit;
    this.far = Math.tanh((this.b - anchor) / (this.limit * 1.6)) * this.limit * 1.6;
    this.a = clamp(this.a, anchor - this.limit * 3, anchor + this.limit * 3);
    this.b = clamp(this.b, anchor - this.limit * 5, anchor + this.limit * 5);
  }
}

/** Smooth, never-repeating drift in [-1, 1]. */
export function drift(time: number, seed: number) {
  return (
    Math.sin(time * 0.61 + seed * 1.7) * 0.5 +
    Math.sin(time * 1.37 + seed * 4.1) * 0.3 +
    Math.sin(time * 2.9 + seed * 9.3) * 0.2
  );
}
