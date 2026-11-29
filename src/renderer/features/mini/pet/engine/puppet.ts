// The puppet: owns the layers, the springs that smooth every channel, the trailing-mass
// physics for hair, cloth, ears and tail, and the per-frame draw.

import {
  MINI_PET_MAX_BYTES,
  MINI_PET_MAX_LAYERS,
  type MiniPetLayer,
} from "../../../../../shared/mini-pet";
import {
  MAX_LAYER_PIXELS,
  MAX_TEXTURE_SIDE,
  MOUTH_SHAPES,
  type Layer,
  type PetCharacter,
} from "./character";
import { drawFace, recordFor, restFace, type Face } from "./face";
import { createRenderer, type Grid } from "./gl";
import { clamp, drift, Spring, Trail } from "./math";
import { bodyPoint, deform, headPoint, restPose, type RigState } from "./rig";

type Vector = { x: number; y: number };
type ArmPose = Extract<Layer, { role: "armPosed" }>["pose"];
type Drawable = { spec: Layer; texture: WebGLTexture; grid: Grid };
type FaceLayer = Drawable & {
  surface: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  pass: "under" | "over";
};

// [frequency (rad/s), damping ratio]. Under 1 the channel overshoots, which is what makes
// ears flick and a landing wobble; at 1 it simply arrives.
const POSE_SPRINGS = {
  headYaw: [10, 0.82],
  headPitch: [10, 0.82],
  headRoll: [9, 0.7],
  headX: [14, 0.8],
  headY: [14, 0.7],
  twist: [6.5, 1],
  sway: [4.5, 0.9],
  lean: [8, 0.6],
  stretch: [21, 0.42],
  armL: [11, 0.55],
  armR: [11, 0.55],
  legL: [13, 0.6],
  legR: [13, 0.6],
  tuck: [15, 0.8],
  earL: [27, 0.34],
  earR: [27, 0.34],
  earFlat: [17, 0.62],
  tailLift: [5.5, 0.6],
  tailCurl: [6, 0.55],
  tailPuff: [22, 0.5],
} as const;
const FACE_SPRINGS = {
  gazeX: [30, 0.9],
  gazeY: [30, 0.9],
  openL: [36, 1],
  openR: [36, 1],
  smile: [15, 0.9],
  iris: [22, 0.5],
  slit: [10, 0.9],
  sparkle: [12, 0.8],
  squeeze: [24, 0.9],
  dizzy: [10, 1],
  browLift: [15, 0.7],
  browTilt: [15, 0.8],
  blush: [5, 1],
  tear: [5, 1],
  tongue: [15, 0.8],
} as const;
const MOUTH_SPRING = [21, 0.85] as const;

/** Read dimensions before decoding, so a tiny compressed layer cannot expand without bound. */
function imageDimensions(src: string): readonly [number, number] | null {
  const prefix = /^data:image\/(png|webp);base64,/.exec(src);
  if (!prefix) return null;
  try {
    const bytes = atob(src.slice(prefix[0].length, prefix[0].length + 48));
    const byte = (at: number) => bytes.charCodeAt(at);
    const little = (at: number) => byte(at) + byte(at + 1) * 256;
    if (prefix[1] === "png") {
      if (!bytes.startsWith("\x89PNG\r\n\x1a\n") || bytes.slice(12, 16) !== "IHDR") return null;
      const big = (at: number) =>
        byte(at) * 2 ** 24 + byte(at + 1) * 2 ** 16 + byte(at + 2) * 256 + byte(at + 3);
      return [big(16), big(20)];
    }
    if (!bytes.startsWith("RIFF") || bytes.slice(8, 12) !== "WEBP") return null;
    switch (bytes.slice(12, 16)) {
      case "VP8X": {
        // A layer is a still. Animated containers would carry additional raster frames.
        if (byte(20) & 2) return null;
        return [1 + little(24) + byte(26) * 65536, 1 + little(27) + byte(29) * 65536];
      }
      case "VP8L":
        if (byte(20) !== 0x2f || bytes.length < 25) return null;
        return [1 + (little(21) & 0x3fff), 1 + ((little(22) >> 6) | ((byte(24) & 0x0f) << 10))];
      case "VP8 ":
        if (bytes.slice(23, 26) !== "\x9d\x01\x2a" || bytes.length < 30) return null;
        return [little(26) & 0x3fff, little(28) & 0x3fff];
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function isTextureDimension(size: number) {
  return Number.isInteger(size) && size > 0 && size <= MAX_TEXTURE_SIDE;
}

function checkLayers(character: PetCharacter, parts: readonly MiniPetLayer[]) {
  const art = character.layers.filter(({ role }) => role !== "faceUnder" && role !== "faceOver");
  if (parts.length !== art.length || parts.length > MINI_PET_MAX_LAYERS)
    throw new Error("Puppet layers do not match its character");
  const pending = new Map(parts.map((part) => [part.name, part]));
  let encoded = 0;
  let pixels = 0;
  for (const { name } of art) {
    const part = pending.get(name);
    if (
      !part ||
      typeof part.image !== "string" ||
      !Number.isFinite(part.x) ||
      Math.abs(part.x) > 8192 ||
      !Number.isFinite(part.y) ||
      Math.abs(part.y) > 8192 ||
      !isTextureDimension(part.width) ||
      !isTextureDimension(part.height)
    ) {
      throw new Error("Invalid puppet layer");
    }
    encoded += part.image.length;
    pixels += part.width * part.height;
    if (encoded > MINI_PET_MAX_BYTES || pixels > MAX_LAYER_PIXELS)
      throw new Error("Puppet layers are too large");
    const size = imageDimensions(part.image);
    if (!size || size[0] !== part.width || size[1] !== part.height)
      throw new Error("Puppet layer image dimensions do not match");
  }
  return pending;
}

async function loadImage(part: MiniPetLayer) {
  const image = new Image();
  image.src = part.image;
  await image.decode();
  if (image.naturalWidth !== part.width || image.naturalHeight !== part.height) {
    throw new Error("Could not load a puppet layer at its declared size");
  }
  return image;
}

function springs<K extends string>(
  config: Record<K, readonly [number, number]>,
  values: Record<NoInfer<K>, number>,
) {
  const keys = Object.keys(config) as K[];
  return { keys, values: recordFor(keys, (key) => new Spring(values[key], ...config[key])) };
}

export function restTarget(char: PetCharacter) {
  return {
    pose: restPose(),
    face: restFace(char.face),
    tail: { speed: 1.7, swing: 0.11 },
    arms: { wave: 0, pawL: 0, pawR: 0 },
  };
}
export type Target = ReturnType<typeof restTarget>;
export type Puppet = Awaited<ReturnType<typeof createPuppet>>;

export async function createPuppet(
  canvas: HTMLCanvasElement,
  char: PetCharacter,
  parts: readonly MiniPetLayer[],
) {
  const pending = checkLayers(char, parts);
  const renderer = createRenderer(canvas);
  const layers: Drawable[] = [];
  const faceLayers: FaceLayer[] = [];

  // The two face canvases ride the head like any other layer.
  let faceScale = 1;
  let faceSignature = "";
  try {
    for (const spec of char.layers) {
      if (spec.role === "faceUnder" || spec.role === "faceOver") {
        const surface = canvas.ownerDocument.createElement("canvas");
        surface.width = char.face.rect.width;
        surface.height = char.face.rect.height;
        // Software-backed: the canvas uploads as a texture each time the face changes.
        const context = surface.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Could not create a puppet face canvas");
        const layer: FaceLayer = {
          spec,
          surface,
          context,
          pass: spec.role === "faceUnder" ? "under" : "over",
          texture: renderer.createTexture(surface, { mipmaps: false }),
          grid: renderer.createGrid(char.face.rect, ...spec.grid),
        };
        faceLayers.push(layer);
        layers.push(layer);
        continue;
      }
      const part = pending.get(spec.name);
      if (!part) throw new Error("Missing puppet layer");
      const image = await loadImage(part);
      layers.push({
        spec,
        texture: renderer.createTexture(image),
        grid: renderer.createGrid(part, ...spec.grid),
      });
    }
  } catch (error) {
    renderer.dispose();
    throw error;
  }

  const pose = restPose();
  const face = { ...restFace(char.face), time: 0 };
  const target = restTarget(char);
  const poseSprings = springs(POSE_SPRINGS, pose);
  const faceSprings = springs(FACE_SPRINGS, face);
  const mouthSprings = recordFor(
    MOUTH_SHAPES,
    (name) => new Spring(face.mouth[name], ...MOUTH_SPRING),
  );
  const availableArmPoses = new Set<ArmPose>();
  for (const { spec } of layers) {
    if (spec.role === "armPosed") availableArmPoses.add(spec.pose);
  }
  const tailSpeed = new Spring(1.7, 4, 1);
  const tailSwing = new Spring(0.11, 5, 0.8);
  const heldness = new Spring(0, 11, 0.8);

  const trails = {
    hairL: new Trail({ frequency: 0.85, damping: 0.27, slack: 0.62 }),
    hairR: new Trail({ frequency: 0.97, damping: 0.25, slack: 0.58 }),
    lockL: new Trail({ frequency: 1.45, damping: 0.28 }),
    lockR: new Trail({ frequency: 1.6, damping: 0.3 }),
    fringe: new Trail({ frequency: 2.4, damping: 0.35, limit: 60 }),
    ahoge: new Trail({ frequency: 2.5, damping: 0.16, slack: 0.7, limit: 70 }),
    charm: new Trail({ frequency: 2.1, damping: 0.13, limit: 40 }),
    tail: new Trail({ frequency: 1.05, damping: 0.3 }),
    sleeveL: new Trail({ frequency: 1.3, damping: 0.4, limit: 110 }),
    sleeveR: new Trail({ frequency: 1.45, damping: 0.4, limit: 110 }),
    skirt: new Trail({ frequency: 1.6, damping: 0.3, limit: 90 }),
    legs: new Trail({ frequency: 1.2, damping: 0.25 }),
    earTrailL: new Trail({ frequency: 3.4, damping: 0.3, limit: 40 }),
    earTrailR: new Trail({ frequency: 3.7, damping: 0.3, limit: 40 }),
    hairY: new Trail({ frequency: 1.35, damping: 0.32, limit: 120 }),
    skirtY: new Trail({ frequency: 2, damping: 0.35, limit: 90 }),
    sleeveY: new Trail({ frequency: 1.6, damping: 0.4, limit: 70 }),
    ahogeY: new Trail({ frequency: 2.8, damping: 0.2, limit: 50 }),
    earY: new Trail({ frequency: 3.2, damping: 0.3, limit: 60 }),
    bunY: new Trail({ frequency: 2.6, damping: 0.3, limit: 40 }),
    body: new Trail({ frequency: 0.8, damping: 0.2, limit: 520 }),
  };

  const state: RigState = {
    pose,
    time: 0,
    plumb: 0,
    tailPhase: 0,
    tailSwing: 0.11,
    sinYaw: 0,
    cosYaw: 1,
    sinPitch: 0,
    cosPitch: 1,
    ...trails,
    legs: { near: 0, far: 0 },
  };

  const puppet = {
    face,
    target,
    blink: 0, // 0 open .. 1 shut, layered over the eye-open channels
    held: false,
    hasArmPose: (pose: ArmPose) => availableArmPoses.has(pose),
    hasTail: layers.some(({ spec }) => spec.role === "tail"),
    dispose: renderer.dispose,
    get stopped() {
      return renderer.stopped;
    },

    /** Matches the face's drawing resolution to how large she is shown (device pixels per scene pixel). */
    setResolution(pixelsPerScene: number) {
      if (renderer.stopped || !Number.isFinite(pixelsPerScene) || pixelsPerScene <= 0) return;
      const next = clamp(Math.ceil(pixelsPerScene * 2) / 2, 0.5, 2);
      if (next === faceScale) return;
      faceScale = next;
      for (const layer of faceLayers) {
        layer.surface.width = Math.ceil(char.face.rect.width * faceScale);
        layer.surface.height = Math.ceil(char.face.rect.height * faceScale);
      }
      faceSignature = "";
    },

    /** Kicks a channel's velocity: an ear flick, a tail snap. */
    nudge(channel: (typeof poseSprings.keys)[number], velocity: number) {
      poseSprings.values[channel].velocity += velocity;
    },

    /**
     * Advances springs and physics. `world` is where her feet are in the wider scene, in
     * illustration pixels, so moving her across the screen swings her hair.
     */
    update(dt: number, time: number, world: Vector) {
      state.time = time;
      for (const key of poseSprings.keys) {
        poseSprings.values[key].target = target.pose[key];
        pose[key] = poseSprings.values[key].step(dt);
      }
      // Height and breath are authored exactly, not chased.
      pose.lift = target.pose.lift;
      pose.breath = target.pose.breath;
      pose.stretch = clamp(pose.stretch, -0.32, 0.32);

      for (const key of faceSprings.keys) {
        faceSprings.values[key].target = target.face[key];
        face[key] = faceSprings.values[key].step(dt);
      }
      for (const name of MOUTH_SHAPES) {
        mouthSprings[name].target = target.face.mouth[name];
        face.mouth[name] = Math.max(0, mouthSprings[name].step(dt));
      }
      face.time = time;

      // Held by the scruff she hangs from the grip and trails behind it; let go and she
      // rights herself.
      heldness.target = puppet.held ? 1 : 0;
      heldness.step(dt);
      trails.body.step(world.x, dt);
      pose.swing = Math.tanh(-trails.body.near / 700) * 0.75 * clamp(heldness.value, 0, 1);

      state.sinYaw = Math.sin(pose.headYaw);
      state.cosYaw = Math.cos(pose.headYaw);
      state.sinPitch = Math.sin(pose.headPitch);
      state.cosPitch = Math.cos(pose.headPitch);
      state.plumb = -(pose.lean + pose.swing);

      tailSpeed.target = target.tail.speed;
      tailSwing.target = target.tail.swing;
      state.tailPhase += tailSpeed.step(dt) * dt;
      state.tailSwing = tailSwing.step(dt);

      // Anchors in scene space drive the trails.
      const head = headPoint(char.head.center, state, char, 0);
      const hips = bodyPoint(char.landmarks.cloth, state, char);
      const headX =
        world.x + head[0] + state.sinYaw * char.head.trail[0] - pose.headRoll * char.head.trail[1];
      const headY = world.y + head[1];
      const hipX = world.x + hips[0];
      const hipY = world.y + hips[1];
      const breeze = (seed: number, amount: number) => drift(time, seed) * amount;
      trails.hairL.step(headX + breeze(1, 7), dt);
      trails.hairR.step(headX + breeze(2, 7), dt);
      trails.lockL.step(headX + breeze(3, 4), dt);
      trails.lockR.step(headX + breeze(4, 4), dt);
      trails.fringe.step(headX + breeze(5, 5), dt);
      trails.ahoge.step(headX + breeze(6, 5), dt);
      trails.charm.step(headX + breeze(7, 2), dt);
      trails.earTrailL.step(headX, dt);
      trails.earTrailR.step(headX, dt);
      trails.tail.step(hipX, dt);
      trails.skirt.step(hipX + breeze(8, 2), dt);
      trails.sleeveL.step(hipX + pose.armL * char.landmarks.sleeveTrail + breeze(9, 4), dt);
      trails.sleeveR.step(hipX - pose.armR * char.landmarks.sleeveTrail + breeze(10, 4), dt);
      trails.legs.step(hipX, dt);
      const dangle = clamp(heldness.value, 0, 1);
      state.legs.near = trails.legs.near * dangle;
      trails.hairY.step(headY, dt);
      trails.ahogeY.step(headY, dt);
      trails.earY.step(headY, dt);
      trails.bunY.step(headY, dt);
      trails.skirtY.step(hipY, dt);
      trails.sleeveY.step(hipY, dt);
    },

    render() {
      if (renderer.stopped) return;
      const drawn = {
        ...face,
        openL: face.openL * (1 - puppet.blink),
        openR: face.openR * (1 - puppet.blink),
      };
      const signature = face.dizzy > 0.02 || face.tear > 0.02 ? "" : faceKey(drawn);
      if (signature === "" || signature !== faceSignature) {
        faceSignature = signature;
        for (const layer of faceLayers) {
          const context = layer.context;
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.clearRect(0, 0, layer.surface.width, layer.surface.height);
          context.setTransform(
            faceScale,
            0,
            0,
            faceScale,
            (char.face.origin[0] - char.face.rect.x) * faceScale,
            (char.face.origin[1] - char.face.rect.y) * faceScale,
          );
          context.rotate(char.face.roll);
          drawFace(context, drawn, char.face, layer.pass);
          renderer.updateTexture(layer.texture, layer.surface);
        }
      }

      // Arm poses swap on a cut: two half-transparent arms read as a ghost.
      const active = (name: ArmPose) => availableArmPoses.has(name) && target.arms[name] > 0.5;
      const left = active("pawL") ? "pawL" : null;
      const right = active("wave") ? "wave" : active("pawR") ? "pawR" : null;
      renderer.begin(char.view);
      for (const { spec, grid, texture } of layers) {
        if (spec.role === "arm" && (spec.side === "left" ? left : right)) continue;
        if (spec.role === "armPosed" && spec.pose !== (spec.side === "left" ? left : right))
          continue;
        deform(spec, grid, state, char);
        renderer.drawGrid(grid, texture);
      }
    },

    /** Scene-space landmarks for particles and hit tests. */
    landmarks() {
      const { crown, mouth, chest, palm, palmRaise, hips, tail, feet } = char.landmarks;
      return {
        head: headPoint(char.head.center, state, char, 0),
        crown: headPoint(crown, state, char, 0),
        mouth: headPoint(mouth, state, char),
        chest: bodyPoint(chest, state, char),
        palm: bodyPoint(
          [palm[0] + pose.armR * palmRaise[0], palm[1] + pose.armR * palmRaise[1]],
          state,
          char,
        ),
        hips: bodyPoint(hips, state, char),
        tail: bodyPoint(tail, state, char),
        feet: bodyPoint(feet, state, char),
      };
    },
  };
  return puppet;
}

const faceChannels = Object.keys(FACE_SPRINGS) as (keyof typeof FACE_SPRINGS)[];
function faceKey(face: Face) {
  let key = "";
  for (const name of faceChannels) key += `${Math.round(face[name] * 200)},`;
  for (const name of MOUTH_SHAPES) key += `${Math.round(face.mouth[name] * 100)},`;
  return key;
}
