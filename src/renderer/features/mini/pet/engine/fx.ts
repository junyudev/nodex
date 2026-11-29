// Loose effects drawn over the puppet: star bursts, hearts, sleepy z's, and the star she
// works on. Positions are scene space, the same pixels as the rig.

import { between, lerp, pick, Spring, TAU } from "./math";
import type { Point, Rectangle, WorkStar } from "./character";
import type { PetHost } from "./index";

type Kind = Parameters<PetHost["burst"]>[0];
type Particle = {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  spin: number;
  angle: number;
  size: number;
  color: string;
  life: number;
  span: number;
  seed: number;
};

const IRIDESCENT = ["#8fe3ff", "#a9a2ff", "#d59bff", "#ff9fe0", "#ffe39a", "#ffffff"] as const;

function fourPoint(ctx: CanvasRenderingContext2D, radius: number, pinch: number) {
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const r = i % 2 === 0 ? radius : radius * pinch;
    const a = (i / 8) * TAU - Math.PI / 2;
    ctx[i === 0 ? "moveTo" : "lineTo"](Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
}

function heart(ctx: CanvasRenderingContext2D, size: number) {
  ctx.beginPath();
  ctx.moveTo(0, size * 0.35);
  ctx.bezierCurveTo(-size * 1.2, -size * 0.35, -size * 0.55, -size * 1.1, 0, -size * 0.45);
  ctx.bezierCurveTo(size * 0.55, -size * 1.1, size * 1.2, -size * 0.35, 0, size * 0.35);
  ctx.closePath();
}

export function createFx(canvas: HTMLCanvasElement, view: Rectangle, star: WorkStar | null) {
  const context = canvas.getContext("2d");
  if (!context) return null;
  const ctx = context;
  const particles: Particle[] = [];
  const starScale = new Spring(0, 14, 0.5);
  let blank = false;
  let clearedWidth = 0;
  let clearedHeight = 0;

  function burst(kind: Kind, [x, y]: Point, count: number) {
    for (let i = 0; i < count && particles.length < 128; i += 1) {
      if (kind === "star") {
        const angle = between(-Math.PI, 0) + between(-0.3, 0.3);
        const speed = between(260, 620);
        particles.push({
          kind,
          x: x + between(-60, 60),
          y: y + between(-20, 10),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          gravity: 620,
          spin: between(-5, 5),
          angle: between(0, TAU),
          size: between(13, 30),
          color: pick(IRIDESCENT),
          life: 0,
          span: between(0.6, 1.1),
          seed: 0,
        });
      } else if (kind === "heart") {
        particles.push({
          kind,
          x: x + between(-150, 150),
          y: y + between(-10, 60),
          vx: between(-25, 25),
          vy: between(-170, -110),
          gravity: 0,
          spin: 0,
          angle: between(-0.3, 0.3),
          size: between(20, 30),
          color: pick(["#ff8fb8", "#ff9fe0", "#ffb3cf"]),
          life: 0,
          span: between(1.1, 1.6),
          seed: between(0, TAU),
        });
      } else {
        particles.push({
          kind,
          x: x + 150,
          y: y + 40,
          vx: 46,
          vy: -84,
          gravity: 0,
          spin: 0,
          angle: -0.18,
          size: 30,
          color: "#e6defc",
          life: 0,
          span: 2.6,
          seed: 0,
        });
      }
    }
  }

  function drawWorkStar(ctx: CanvasRenderingContext2D, time: number, [x, y]: Point) {
    const scale = starScale.value;
    if (scale < 0.02 || !star) return;
    ctx.save();
    ctx.translate(x, y + star.at + Math.sin(time * 2.3) * 10);
    ctx.scale(scale, scale);
    const glow = ctx.createRadialGradient(0, 0, 6, 0, 0, star.glow);
    glow.addColorStop(0, star.glowColors[0]);
    glow.addColorStop(1, star.glowColors[1]);
    ctx.fillStyle = glow;
    ctx.fillRect(-star.glow, -star.glow, star.glow * 2, star.glow * 2);

    // A flat star turning on its vertical axis: it thins to an edge and opens again.
    const turn = Math.cos(time * 2.1);
    ctx.save();
    ctx.scale(lerp(0.16, 1, Math.abs(turn)), 1);
    fourPoint(ctx, star.radius, 0.34);
    const sheen = ctx.createConicGradient(time * 1.3, 0, 0);
    star.sheen.forEach((color, i, list) => sheen.addColorStop(i / (list.length - 1), color));
    ctx.fillStyle = sheen;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = turn > 0 ? star.front : star.back;
    ctx.fillRect(-100, -100, 100, 200);
    ctx.fillStyle = star.streak;
    ctx.fillRect(-100, -100, 200, 100);
    ctx.restore();
    ctx.lineJoin = "round";
    ctx.lineWidth = star.outlineWidth;
    ctx.strokeStyle = star.outline;
    ctx.stroke();
    ctx.restore();

    for (let i = 0; i < 3; i += 1) {
      const a = time * 1.7 + (i * TAU) / 3;
      const depth = Math.sin(a);
      ctx.save();
      ctx.translate(Math.cos(a) * star.orbit[0], depth * star.orbit[1] - 6);
      ctx.globalAlpha = 0.55 + 0.45 * depth;
      fourPoint(ctx, 13 + depth * 4, 0.3);
      ctx.fillStyle = star.orbitColors[i];
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function draw(dt: number, time: number, work: { amount: number; at: Point }) {
    starScale.target = star ? work.amount : 0;
    starScale.step(dt);
    // Nothing to show is the usual case: leave the cleared canvas alone.
    const empty = particles.length === 0 && starScale.value < 0.02 && starScale.target === 0;
    if (empty && blank && canvas.width === clearedWidth && canvas.height === clearedHeight) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    blank = empty;
    clearedWidth = canvas.width;
    clearedHeight = canvas.height;
    if (empty) return;
    const sx = canvas.width / view.width;
    const sy = canvas.height / view.height;
    ctx.setTransform(sx, 0, 0, sy, -view.x * sx, -view.y * sy);
    drawWorkStar(ctx, time, work.at);

    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.span) {
        particles.splice(i, 1);
        continue;
      }
      const u = p.life / p.span;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      ctx.save();
      ctx.translate(p.x + (p.kind === "heart" ? Math.sin(time * 3 + p.seed) * 14 : 0), p.y);
      ctx.rotate(p.angle);
      ctx.globalAlpha = Math.min(1, u * 8) * (1 - u * u);
      ctx.fillStyle = p.color;
      if (p.kind === "star") {
        fourPoint(ctx, p.size * (1 - u * 0.4), 0.3);
        ctx.fill();
      } else if (p.kind === "heart") {
        heart(ctx, p.size * Math.min(1, 0.4 + u * 3));
        ctx.fill();
      } else {
        const size = p.size * (0.7 + u * 0.9);
        ctx.font = `800 ${size}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
        ctx.lineWidth = 6;
        ctx.strokeStyle = "rgba(60, 44, 120, 0.55)";
        ctx.strokeText("z", 0, 0);
        ctx.fillText("z", 0, 0);
      }
      ctx.restore();
    }
  }

  return {
    burst,
    draw,
    dispose() {
      particles.length = 0;
      ctx.resetTransform();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
