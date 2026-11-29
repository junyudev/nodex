import type { MiniPetLayer } from "../../../../../shared/mini-pet";
import { createBrain } from "./brain";
import { parsePetCharacter, type PetCharacter, type Point } from "./character";
import { createFx } from "./fx";
import { clamp } from "./math";
import { createPuppet } from "./puppet";

export { parsePetCharacter, type PetCharacter } from "./character";

export type PetStatus = "idle" | "working" | "attention" | "failed";
export type PetRegion = "head" | "body" | "tail";
type Position = { x: number; y: number };

export interface PetHost {
  burst(kind: "star" | "heart" | "zzz", at: readonly [number, number], count: number): void;
}

export interface PetView {
  /** Advance by dt seconds and draw. World is where her feet are on the wider screen, in character pixels. */
  step(dt: number, world: Position): void;
  /** The pointer in character pixels, or null when it is elsewhere. */
  point(position: Position | null): void;
  setStatus(status: PetStatus): void;
  celebrate(): void;
  tap(region: PetRegion): void;
  pickUp(): void;
  putDown(): void;
  /** Which part of her is under a point in character pixels, or null. */
  regionAt(position: Position): PetRegion | null;
  /** Device pixels per character pixel, so the face is drawn at the size it is shown. */
  setResolution(pixelsPerCharacterPixel: number): void;
  /** True while a gesture, petting or holding makes full frame rate worth it. */
  readonly busy: boolean;
  readonly asleep: boolean;
  /** A point above her head and the ground point, in character pixels, for anchoring UI. */
  landmarks(): { crown: readonly [number, number]; feet: readonly [number, number] };
  dispose(): void;
}

const DOUBLE_TAP = 0.3;
const FRAME = 1 / 60;
const MAX_COORDINATE = 1e7;
const silentHost: PetHost = { burst() {} };

function finite(position: Position) {
  return Number.isFinite(position.x) && Number.isFinite(position.y);
}

function bounded({ x, y }: Position): Position {
  return {
    x: clamp(x, -MAX_COORDINATE, MAX_COORDINATE),
    y: clamp(y, -MAX_COORDINATE, MAX_COORDINATE),
  };
}

export async function createPetView(
  canvas: HTMLCanvasElement,
  effects: HTMLCanvasElement,
  pet: { character: PetCharacter; layers: readonly MiniPetLayer[] },
): Promise<PetView> {
  const character = parsePetCharacter(pet.character);
  if (!character) throw new Error("Invalid puppet character");
  const puppet = await createPuppet(canvas, character, pet.layers);
  const fx = createFx(effects, character.view, character.workStar);
  const brain = createBrain(puppet, character, fx ?? silentHost);
  let now = 0;
  let pointer: Position | null = null;
  let moved = false;
  let pendingTap: { region: PetRegion; at: number } | null = null;
  let disposed = false;

  function advance(dt: number, world: Position) {
    now += dt;
    if (pendingTap && now - pendingTap.at >= DOUBLE_TAP) {
      brain.tap(pendingTap.region);
      pendingTap = null;
    }
    brain.update(dt, now);
    puppet.update(dt, now, world);
  }

  return {
    step(dt, world) {
      if (puppet.stopped || !Number.isFinite(dt) || dt < 0 || !finite(world)) return;
      // Bound catch-up after a suspended window. Trails still run in short, stable steps.
      const elapsed = Math.min(dt, 0.25);
      const substeps = Math.max(1, Math.ceil(elapsed / FRAME));
      const h = elapsed / substeps;
      const feet = bounded(world);
      now += Math.min(dt, 3600) - elapsed;
      brain.point(pointer, moved ? elapsed : 0);
      moved = false;
      for (let i = 0; i < substeps; i += 1) advance(h, feet);
      puppet.render();
      fx?.draw(elapsed, now, {
        amount: brain.status === "working" ? 1 : 0,
        at: puppet.landmarks().palm,
      });
    },
    point(position) {
      const next = position && finite(position) ? bounded(position) : null;
      moved ||= next?.x !== pointer?.x || next?.y !== pointer?.y;
      pointer = next;
    },
    setStatus: brain.setStatus,
    celebrate: brain.celebrate,
    tap(region) {
      if (pendingTap) {
        pendingTap = null;
        brain.doubleTap();
        return;
      }
      pendingTap = { region, at: now };
    },
    pickUp() {
      pendingTap = null;
      brain.pickUp();
    },
    putDown: brain.putDown,
    regionAt(position) {
      if (!finite(position)) return null;
      const marks = puppet.landmarks();
      const near = ([x, y]: Point, [rx, ry]: Point) =>
        ((position.x - x) / rx) ** 2 + ((position.y - y) / ry) ** 2 < 1;
      if (near(marks.head, character.hit.head)) return "head";
      if (puppet.hasTail && near(marks.tail, character.hit.tail)) return "tail";
      return near(marks.hips, character.hit.body) ? "body" : null;
    },
    setResolution: puppet.setResolution,
    get busy() {
      return !puppet.stopped && (pendingTap !== null || brain.busy);
    },
    get asleep() {
      return brain.asleep;
    },
    landmarks() {
      const { crown, feet } = puppet.landmarks();
      return { crown, feet };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pendingTap = null;
      fx?.dispose();
      puppet.dispose();
    },
  };
}
