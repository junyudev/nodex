// The brain decides what she wants to be doing and writes targets for the puppet's channels.
// It never moves anything directly: springs carry every change, so any state can interrupt
// any other and still read as one continuous performance.
//
// Each frame the targets are composed in layers: mood (the work status she mirrors), then
// attention (the pointer or her own wandering gaze), then touch (petting, being held), then
// a one-shot gesture, then the involuntary layer (breath, blinks, twitches).

import { MOUTH_SHAPES, type PetCharacter } from "./character";
import type { Face, MouthWeights } from "./face";
import type { PetHost, PetRegion, PetStatus } from "./index";
import { between, clamp, drift, lerp, smoothstep } from "./math";
import { restTarget, type Puppet, type Target } from "./puppet";

type Gesture = { duration: number; apply(t: number, target: Target, phase: number): void };
type GestureName = "wave" | "jump" | "hiss" | "notice" | "boop" | "yawn" | "startle" | "cheer";
const ease = (u: number) => smoothstep(0, 1, u);
const arc = (u: number) => 4 * u * (1 - u);
/** Rises over `attack`, holds, falls over `release`; `u` runs 0..1. */
const envelope = (u: number, attack = 0.15, release = 0.25) =>
  smoothstep(0, attack, u) * (1 - smoothstep(1 - release, 1, u));

function setMouth(face: Face, weights: Partial<MouthWeights>, amount = 1) {
  for (const name of MOUTH_SHAPES)
    face.mouth[name] = lerp(face.mouth[name], weights[name] ?? 0, amount);
}
function blend<K extends string>(
  object: Record<NoInfer<K>, number>,
  values: Partial<Record<K, number>>,
  amount = 1,
) {
  for (const key in values) {
    const value = values[key];
    if (value !== undefined) object[key] = lerp(object[key], value, amount);
  }
}

export function createBrain(puppet: Puppet, char: PetCharacter, host: PetHost) {
  let status: PetStatus = "idle";
  let statusSince = 0;
  let now = 0;
  let gesture: (Gesture & { start: number; fired: Set<string> }) | null = null;
  let asleep = false;
  let petting = 0; // 0..1 how much she feels stroked
  let lastTouch = 0; // last time the person did anything
  let pokes: number[] = [];

  const pointer = { x: 0, y: 0, at: -100, speed: 0, present: false };
  const gazeWander = { x: 0, y: 0, until: 0 };
  let breathPhase = 0;
  let nextBlink = 2;
  let blinkStart = -1;
  let blinkAgain = false;
  let nextTwitch = 3;
  let nextFidget = 9;
  let nextHeart = 0;
  let nextSnore = 0;

  function play(next: Gesture) {
    gesture = { ...next, start: now, fired: new Set<string>() };
  }
  const once = (key: string, action: () => void) => {
    if (!gesture || gesture.fired.has(key)) return;
    gesture.fired.add(key);
    action();
  };
  const touched = () => {
    lastTouch = now;
    if (asleep) {
      asleep = false;
      play(GESTURES.notice);
    }
  };

  function burst(kind: Parameters<PetHost["burst"]>[0], mark: "feet" | "crown", count: number) {
    host.burst(kind, puppet.landmarks()[mark], count);
  }

  const GESTURES: Record<GestureName, Gesture> = {
    wave: {
      duration: 1.9,
      apply(t, T, u) {
        const e = envelope(u, 0.12, 0.2);
        // The resting arm starts up, then the raised arm takes over mid-swing so the change
        // of drawing is hidden inside the motion.
        const raised = puppet.hasArmPose("wave") && t > 0.1 && t < this.duration - 0.14;
        T.arms.wave = raised ? 1 : 0;
        T.pose.armR = raised
          ? Math.sin((t - 0.1) * 13) * 0.17 * e
          : puppet.hasArmPose("wave")
            ? 0.5 * (t < 1 ? 1 : 0)
            : (0.62 + Math.sin(t * 13) * 0.2) * e;
        T.pose.headRoll += 0.09 * e;
        T.pose.sway += -0.012 * e;
        T.pose.earL += 0.35 * e;
        T.pose.earR += 0.35 * e;
        blend(T.face, { smile: 0.55, sparkle: 0.35, blush: 0.9, browLift: 0.4 }, e);
        blend(T.face, { openR: 0, smile: 0.9 }, envelope(clamp((u - 0.3) / 0.35, 0, 1), 0.3, 0.3));
        setMouth(T.face, { open: 1 }, e);
        T.tail.speed = 5;
        T.tail.swing = 0.2;
      },
    },
    jump: {
      duration: 1.1,
      apply(t, T) {
        setMouth(T.face, { open: 1 });
        if (t < 0.17) {
          T.pose.stretch = -0.15 * ease(t / 0.17);
          T.pose.armL = -0.1;
          T.pose.armR = -0.1;
        } else if (t < 0.69) {
          const a = (t - 0.17) / 0.52;
          once("launch", () => {
            puppet.nudge("stretch", 2.4);
            burst("star", "feet", 5);
          });
          T.pose.lift = 215 * arc(a);
          T.pose.stretch = lerp(0.12, -0.03, a);
          T.pose.tuck = Math.sin(Math.PI * a) * 0.75;
          T.pose.armL = 0.5 * Math.sin(Math.PI * a);
          T.pose.armR = 0.5 * Math.sin(Math.PI * a);
          T.pose.tailLift = 0.5;
          blend(T.face, { smile: 0.4, sparkle: 0.8, openL: 1.12, openR: 1.12 });
        } else {
          once("land", () => {
            puppet.nudge("stretch", -3.6);
            burst("star", "feet", 7);
          });
          blend(T.face, { smile: 1, openL: 0, openR: 0 }, 1 - smoothstep(0.75, 1.05, t));
        }
      },
    },
    hiss: {
      duration: 2.6,
      apply(t, T) {
        const fury = 1 - smoothstep(1.15, 1.45, t);
        const sulk = 1 - fury;
        once("puff", () => {
          puppet.nudge("stretch", 2.2);
          puppet.nudge("tailPuff", 30);
        });
        blend(T.face, { squeeze: 1, browTilt: 1, blush: 0.9 }, fury);
        setMouth(T.face, { hiss: 1 }, fury);
        blend(
          T.pose,
          { earFlat: 1, tailPuff: 1, tailLift: 0.55, stretch: 0.05, lean: 0.03, headPitch: 0.1 },
          fury,
        );
        T.pose.headX += Math.sin(t * 46) * 5 * fury;
        T.pose.armL = 0.2 * fury;
        T.pose.armR = 0.2 * fury;
        // Then she sulks: a sideways glare and a pout, tail still thrashing.
        blend(
          T.face,
          { openL: 0.7, openR: 0.7, browTilt: 0.85, slit: 0.15, gazeX: -0.8, gazeY: 0.1 },
          sulk,
        );
        setMouth(T.face, { pout: 1 }, sulk);
        blend(T.pose, { headYaw: 0.16, headRoll: -0.05, earFlat: 0.5 }, sulk);
        T.tail.speed = 9;
        T.tail.swing = 0.22;
      },
    },
    notice: {
      duration: 1.1,
      apply(_t, T, u) {
        const e = envelope(u, 0.1, 0.4);
        once("perk", () => {
          puppet.nudge("stretch", 1.5);
          puppet.nudge("earL", 5);
          puppet.nudge("earR", -5);
        });
        blend(T.face, { openL: 1.2, openR: 1.2, iris: 0.92, browLift: 0.9, slit: 1.3 }, e);
        setMouth(T.face, { open: 1 }, e);
        T.pose.earL += 0.5 * e;
        T.pose.earR += 0.5 * e;
      },
    },
    boop: {
      duration: 0.9,
      apply(_t, T, u) {
        const e = envelope(u, 0.08, 0.5);
        once("dip", () => {
          puppet.nudge("headY", 150);
          puppet.nudge("earL", -6);
          puppet.nudge("earR", -6);
        });
        blend(T.face, { openL: 0, openR: 0, smile: 0.4, blush: 1.1 }, envelope(u, 0.05, 0.6));
        setMouth(T.face, { cat: 1 }, e);
      },
    },
    yawn: {
      duration: 3,
      apply(_t, T, u) {
        const e = envelope(u, 0.3, 0.3);
        blend(
          T.face,
          { openL: 0.05, openR: 0.05, browLift: 0.6, tear: 0.5 * smoothstep(0.5, 0.8, u) },
          e,
        );
        setMouth(T.face, { yawn: 1 }, e);
        blend(
          T.pose,
          { headPitch: -0.14, armL: 0.22, armR: 0.22, stretch: 0.045, earFlat: 0.4, tailLift: 0.3 },
          e,
        );
      },
    },
    startle: {
      duration: 0.7,
      apply(_t, T, u) {
        const e = envelope(u, 0.05, 0.5);
        once("jolt", () => {
          puppet.nudge("stretch", 3);
          puppet.nudge("tailPuff", 18);
        });
        blend(T.face, { openL: 1.28, openR: 1.28, iris: 0.8, slit: 0.1, browLift: 1 }, e);
        setMouth(T.face, { o: 1 }, e);
        T.pose.earL += 0.7 * e;
        T.pose.earR += 0.7 * e;
      },
    },
    cheer: {
      duration: 2.2,
      apply(t, T) {
        const hop = t % 1.1;
        if (hop < 0.62 && t < 2.1) {
          const a = hop / 0.62;
          once(`hop${Math.floor(t / 1.1)}`, () => {
            puppet.nudge("stretch", 2);
            burst("star", "crown", 8);
          });
          T.pose.lift = 150 * arc(a);
          T.pose.tuck = Math.sin(Math.PI * a) * 0.6;
          T.pose.armL = 0.55;
          T.pose.armR = 0.55;
        } else {
          once(`land${Math.floor(t / 1.1)}`, () => puppet.nudge("stretch", -3));
        }
        blend(T.face, { sparkle: 1, openL: 1.12, openR: 1.12, smile: 0.5, blush: 1 });
        setMouth(T.face, { open: 1 });
        T.tail.speed = 7;
        T.tail.swing = 0.24;
        T.pose.tailLift = 0.5;
      },
    },
  };

  const MOODS: Record<PetStatus, (target: Target, time: number) => void> = {
    idle(T) {
      setMouth(T.face, { cat: 0.75, smile: 0.25 });
      T.face.smile = 0.12;
    },
    working(T, t) {
      // Her hands stay where they rest; the star she is working on turns just above her open
      // hand, and she watches it, tongue out, completely absorbed.
      blend(T.face, {
        openL: 0.84,
        openR: 0.84,
        slit: 0.6,
        browTilt: 0.3,
        tongue: 1,
        gazeY: 0.45 + Math.sin(t * 2.3) * 0.08,
        gazeX: 0.8,
      });
      setMouth(T.face, { smile: 1 });
      blend(T.pose, {
        headPitch: 0.12,
        headYaw: 0.1,
        headRoll: 0.06 + Math.sin(t * 0.9) * 0.03,
        earL: 0.25,
        earR: 0.25,
        lean: 0.012,
      });
      T.tail.speed = 4.2;
      T.tail.swing = 0.13;
    },
    attention(T, t) {
      // Asking: head tilted, eyes wide, tail curled into a question mark.
      const bob = Math.sin(t * 2.2);
      blend(T.face, {
        openL: 1.14,
        openR: 1.14,
        sparkle: 0.55,
        browLift: 0.7,
        blush: 0.75,
        slit: 1.25,
      });
      setMouth(T.face, { o: 0.45, smile: 0.55 });
      blend(T.pose, {
        headRoll: 0.13 + bob * 0.015,
        earL: 0.55,
        earR: 0.55,
        tailLift: 0.62,
        tailCurl: 0.75,
        sway: bob * 0.006,
        stretch: 0.02 + bob * 0.012,
      });
      // One paw up and beckoning, like a lucky cat: a few quick dips, then a rest.
      T.arms.pawR = 1;
      T.pose.armR = Math.max(0, Math.sin(t * 6)) * 0.07 * (Math.sin(t * 0.9) > 0 ? 1 : 0);
      T.tail.speed = 2.6;
      T.tail.swing = 0.06;
    },
    failed(T) {
      const since = now - statusSince;
      const dazed = 1 - smoothstep(1.7, 2.2, since);
      blend(T.face, { dizzy: 1, blush: 0.2 }, dazed);
      setMouth(T.face, { wavy: 1 }, dazed);
      T.pose.headRoll += Math.sin(since * 5.5) * 0.13 * dazed;
      T.pose.sway += Math.sin(since * 5.5 + 1) * 0.02 * dazed;
      blend(
        T.face,
        { openL: 0.72, openR: 0.72, browTilt: -1, tear: 1, gazeY: 0.55, blush: 0.3 },
        1 - dazed,
      );
      setMouth(T.face, { wavy: 0.7, frown: 0.3 }, 1 - dazed);
      blend(
        T.pose,
        {
          earFlat: 0.9,
          headPitch: 0.24,
          stretch: -0.045,
          tailLift: -0.12,
          armL: -0.06,
          armR: -0.06,
        },
        1 - dazed,
      );
      T.tail.speed = 0.6;
      T.tail.swing = 0.03;
    },
  };

  function attend(T: Target, weight: number) {
    const { head } = puppet.landmarks();
    let dx;
    let dy;
    const engaged = pointer.present && now - pointer.at < 3.2;
    if (engaged) {
      dx = pointer.x - head[0];
      dy = pointer.y - (head[1] + char.attention.eyeLine);
      // A darting pointer is prey: pupils blow wide, ears swivel forward.
      const hunt = clamp(pointer.speed / 2200, 0, 1) * weight;
      T.face.slit = lerp(T.face.slit, 1.5, hunt);
      T.pose.earL += 0.3 * weight * (0.4 + hunt);
      T.pose.earR += 0.3 * weight * (0.4 + hunt);
    } else {
      if (now > gazeWander.until) {
        const away = Math.random() < 0.45;
        gazeWander.x = away ? between(-520, 520) : 0;
        gazeWander.y = away ? between(-260, 200) : 0;
        gazeWander.until = now + between(1.4, 4.2);
      }
      dx = gazeWander.x;
      dy = gazeWander.y;
      weight *= 0.75;
    }
    const yaw = clamp(dx / char.attention.lookReach, -1, 1) * 0.33 * weight;
    const pitch = clamp(dy / char.attention.lookReach, -1, 1) * 0.25 * weight;
    T.pose.headYaw += yaw;
    T.pose.headPitch += pitch;
    T.pose.headRoll += yaw * 0.17;
    T.pose.twist += yaw * 0.6;
    T.pose.sway += yaw * 0.013;
    T.face.gazeX = clamp(
      T.face.gazeX + clamp(dx / char.attention.gazeReach, -1, 1) * weight,
      -1,
      1,
    );
    T.face.gazeY = clamp(
      T.face.gazeY + clamp(dy / char.attention.gazeReach, -1, 1) * weight,
      -1,
      1,
    );
  }

  function feelPetting(T: Target, dt: number) {
    const { head } = puppet.landmarks();
    const over =
      pointer.present &&
      Math.hypot(pointer.x - head[0], pointer.y - head[1]) < char.attention.petRadius &&
      now - pointer.at < 0.25;
    const stroking = over && pointer.speed > 90 && !puppet.held;
    petting = clamp(petting + (stroking ? 2.4 : -1.1) * dt, 0, 1);
    const bliss = smoothstep(0.35, 0.8, petting);
    if (bliss <= 0.001) return 0;
    const side = clamp((pointer.x - head[0]) / char.attention.petRadius, -1, 1);
    blend(T.face, { openL: 0, openR: 0, smile: 1, blush: 1.25, browLift: 0.3 }, bliss);
    setMouth(T.face, { cat: 0.6, smile: 0.4 }, bliss);
    blend(
      T.pose,
      {
        earFlat: 0.5,
        headRoll: side * 0.1,
        headY: -7,
        tailLift: 0.45,
        tailCurl: 0.3,
        sway: side * 0.01,
      },
      bliss,
    );
    T.tail.speed = lerp(T.tail.speed, 1.5, bliss);
    T.tail.swing = lerp(T.tail.swing, 0.22, bliss);
    if (bliss > 0.6 && now > nextHeart) {
      burst("heart", "crown", 1);
      nextHeart = now + between(0.35, 0.7);
    }
    lastTouch = now;
    return bliss;
  }

  function involuntary(T: Target, dt: number) {
    breathPhase += dt * (asleep ? 1.25 : status === "working" ? 2.5 : 2.05);
    T.pose.breath = Math.sin(breathPhase) * (asleep ? 1.5 : 1);

    T.pose.headYaw += drift(now, 11) * 0.02;
    T.pose.headPitch += drift(now, 12) * 0.015;
    T.pose.headRoll += drift(now, 13) * 0.013;
    T.pose.sway += drift(now * 0.6, 14) * 0.005;

    // Blink: shut in 70 ms, hold, open over 140 ms. Sometimes twice.
    const shut = Math.max(puppet.face.squeeze, puppet.face.dizzy) > 0.3 || T.face.openL < 0.3;
    if (blinkStart < 0 && now > nextBlink && !shut) blinkStart = now;
    if (blinkStart >= 0) {
      const b = now - blinkStart;
      puppet.blink = b < 0.07 ? b / 0.07 : b < 0.11 ? 1 : Math.max(0, 1 - (b - 0.11) / 0.14);
      if (b > 0.25) {
        blinkStart = -1;
        puppet.blink = 0;
        blinkAgain = !blinkAgain && Math.random() < 0.22;
        nextBlink = now + (blinkAgain ? 0.12 : between(1.8, 5.5));
      }
    }

    if (now > nextTwitch) {
      const kick = between(6, 11) * (Math.random() < 0.5 ? 1 : -1);
      const which = Math.random();
      if (which < 0.45) puppet.nudge("earL", kick);
      else if (which < 0.9) puppet.nudge("earR", kick);
      else puppet.nudge("tailCurl", 4);
      nextTwitch = now + between(asleep ? 4 : 1.6, asleep ? 9 : 6);
    }
  }

  function fidget() {
    if (now < nextFidget || gesture || asleep || puppet.held || status !== "idle") return;
    // Quiet means nobody has touched her and the pointer has been still.
    const quiet = now - Math.max(lastTouch, pointer.at);
    nextFidget = now + between(7, 15);
    if (quiet > 80) {
      asleep = true;
      return;
    }
    if (quiet < 6) return;
    const roll = Math.random();
    if (quiet > 30 && roll < 0.35) play(GESTURES.yawn);
    else if (roll < 0.7) puppet.nudge("tailCurl", 6);
    else {
      puppet.nudge("earL", 9);
      puppet.nudge("earR", -9);
    }
  }

  return {
    get status() {
      return status;
    },
    get asleep() {
      return asleep;
    },
    /** True while something is worth watching at full frame rate. */
    get busy() {
      return Boolean(gesture) || petting > 0 || puppet.held;
    },

    setStatus(next: PetStatus) {
      if (next === status) return;
      const previous = status;
      status = next;
      statusSince = now;
      touched();
      gesture = null;
      if (next === "attention") play(GESTURES.notice);
      if (next === "idle" && previous !== "failed") play(GESTURES.cheer);
    },

    /** The pointer in scene space, or null when it has left. */
    point(position: { x: number; y: number } | null, dt: number) {
      if (!position) {
        pointer.present = false;
        return;
      }
      const distance = Math.hypot(position.x - pointer.x, position.y - pointer.y);
      if (pointer.present && dt > 0) pointer.speed = lerp(pointer.speed, distance / dt, 0.3);
      if (distance > 2) {
        if ((!pointer.present || now - pointer.at > 12) && !gesture && !asleep && status === "idle")
          play(GESTURES.notice);
        pointer.at = now;
        // Only a pointer moving close by wakes her; the rest of the screen is far away.
        const { head } = puppet.landmarks();
        if (
          asleep &&
          distance > 30 &&
          Math.hypot(position.x - head[0], position.y - head[1]) < char.attention.wakeRadius
        )
          touched();
      }
      pointer.x = position.x;
      pointer.y = position.y;
      pointer.present = true;
    },

    tap(region: PetRegion) {
      touched();
      pokes = pokes.filter((at) => now - at < 2.4);
      pokes.push(now);
      if (region === "tail" || pokes.length >= 4) {
        pokes = [];
        play(GESTURES.hiss);
      } else if (region === "head") {
        play(GESTURES.boop);
      } else {
        play(GESTURES.wave);
      }
    },

    celebrate() {
      touched();
      play(GESTURES.cheer);
    },

    doubleTap() {
      touched();
      pokes = [];
      play(GESTURES.jump);
    },

    pickUp() {
      touched();
      puppet.held = true;
      play(GESTURES.startle);
    },

    putDown() {
      puppet.held = false;
      lastTouch = now;
      puppet.nudge("stretch", -3.2);
      burst("star", "feet", 4);
    },

    update(dt: number, time: number) {
      now = time;
      const T = restTarget(char);
      MOODS[status](T, time);

      if (asleep) {
        blend(T.face, { openL: 0, openR: 0, smile: 0, blush: 0.7 });
        setMouth(T.face, { smile: 0.5, o: 0.5 * (0.5 + 0.5 * Math.sin(breathPhase)) });
        blend(T.pose, {
          headPitch: 0.26 + Math.sin(breathPhase) * 0.02,
          headRoll: 0.1,
          earFlat: 0.3,
          tailCurl: 0.55,
          tailLift: 0.2,
          stretch: -0.02,
        });
        T.tail.swing = 0.02;
        if (now > nextSnore) {
          burst("zzz", "crown", 1);
          nextSnore = now + 2.6;
        }
      } else {
        const bliss = feelPetting(T, dt);
        const focus = { idle: 1, attention: 0.9, working: 0.12, failed: 0.3 }[status];
        attend(T, focus * (1 - bliss * 0.7));
      }

      if (puppet.held) {
        blend(T.face, {
          openL: 1.1,
          openR: 1.1,
          gazeY: 0.55,
          browTilt: -0.5,
          browLift: 0.5,
          blush: 0.8,
        });
        setMouth(T.face, { pout: 0.6, o: 0.4 });
        blend(T.pose, {
          armL: 0.12,
          armR: 0.12,
          tailCurl: 0.7,
          earFlat: 0.35,
          stretch: 0.06,
          headPitch: 0.08,
        });
        T.tail.speed = 5;
      }

      if (gesture) {
        const t = now - gesture.start;
        if (t >= gesture.duration) gesture = null;
        else gesture.apply(t, T, t / gesture.duration);
      }
      involuntary(T, dt);
      fidget();

      puppet.target.pose = T.pose;
      puppet.target.face = T.face;
      puppet.target.tail = T.tail;
      puppet.target.arms = T.arms;
    },
  };
}
