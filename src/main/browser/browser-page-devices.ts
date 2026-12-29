import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  BROWSER_PAGE_DEVICES,
  type BrowserPageDevice,
} from "../../shared/browser/browser-permissions";
import type {
  BrowserPageFrame,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import { allowsDevice, type ElectronPrivacy } from "../platform/electron/ElectronPrivacy";

const LOOK_EVERY = "1 second";
/** A page busy with its own work answers late; the next look asks it again. */
const ANSWER_WITHIN = "2 seconds";
/** Outlasts a camera that is slow to start. */
const DEVICE_STARTS_WITHIN_MS = 60_000;
/** A page that listens only for an instant is noticed all the same. */
const SHORTEST_NOTICE_MS = 5_000;

const IN_PAGE = "__nodexDevicesInUse";
const REMEMBER = `(${rememberDeviceTracks.toString()})(${JSON.stringify(IN_PAGE)})`;
const READ = `window.${IN_PAGE}?.()`;

interface Watch {
  readonly frames: Set<BrowserPageFrame>;
  askedAt: number;
}

/**
 * Which of its person's devices each page is using. Electron does not report it, so the page is
 * asked: Main hands over every device, and looks into the page from that moment until it lets go.
 * Pages that never ask for a device are left alone.
 *
 * This tells a person about a page they use. A page that sets out to hide what it records can;
 * the operating system's own camera and microphone marks are the ones that cannot be fooled.
 */
export class BrowserPageDevices {
  private readonly watches = new Map<number, Watch>();

  constructor(
    private readonly privacy: Pick<ElectronPrivacy["Service"], "requestDeviceAccess">,
    private readonly fork: (effect: Effect.Effect<void>) => void,
    private readonly changed: (webContentsId: number, inUse: readonly BrowserPageDevice[]) => void,
  ) {}

  /**
   * Lets the page have the devices its person allowed it, once the system allows them as well and
   * its use of them can be seen. Electron would hand them over without having the system ask.
   */
  admit(
    contents: BrowserWebContentsLike,
    origin: string,
    devices: readonly BrowserPageDevice[],
    answer: (allowed: boolean) => void,
  ): void {
    const { id } = contents;
    this.fork(
      Effect.gen(
        function* (this: BrowserPageDevices) {
          // The page gets all of them or none, so a refusal spares the person the next question.
          for (const device of devices) {
            if (!allowsDevice(yield* this.privacy.requestDeviceAccess(device)))
              return answer(false);
          }
          // A page can close while its person is still being asked.
          if (contents.isDestroyed()) return answer(false);
          const frames = (contents.mainFrame?.framesInSubtree ?? []).filter(
            (frame) => frame.origin === origin,
          );
          yield* Effect.forEach(frames, (frame) => ask(frame, REMEMBER), {
            concurrency: "unbounded",
            discard: true,
          }).pipe(Effect.ensuring(Effect.sync(() => answer(true))));
          yield* this.watch(id, frames);
        }.bind(this),
      ),
    );
  }

  /** The page is gone, and what it recorded with is free again. */
  forget(webContentsId: number): void {
    this.watches.delete(webContentsId);
  }

  private watch(webContentsId: number, frames: readonly BrowserPageFrame[]): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserPageDevices) {
        const askedAt = yield* Clock.currentTimeMillis;
        const current = this.watches.get(webContentsId);
        if (current) {
          current.askedAt = askedAt;
          for (const frame of frames) current.frames.add(frame);
          return;
        }
        const watch: Watch = { askedAt, frames: new Set(frames) };
        this.watches.set(webContentsId, watch);

        let shown: readonly BrowserPageDevice[] = [];
        let shownSince = askedAt;
        while (true) {
          const inUse = yield* look(watch.frames);
          if (this.watches.get(webContentsId) !== watch) return;
          const now = yield* Clock.currentTimeMillis;
          const lettingGo = inUse?.length === 0 && shown.length > 0;
          if (inUse && !(lettingGo && now - shownSince < SHORTEST_NOTICE_MS)) {
            if (inUse.join() !== shown.join()) {
              if (shown.length === 0) shownSince = now;
              shown = inUse;
              this.changed(webContentsId, inUse);
            }
          }
          if (shown.length === 0 && now - watch.askedAt >= DEVICE_STARTS_WITHIN_MS) {
            this.watches.delete(webContentsId);
            return;
          }
          yield* Effect.sleep(LOOK_EVERY);
        }
      }.bind(this),
    );
  }
}

/** The devices in use across a page's frames, or null when one of them did not answer in time. */
const look = Effect.fn("BrowserPageDevices.look")(function* (frames: Set<BrowserPageFrame>) {
  const answers = yield* Effect.forEach(
    [...frames],
    (frame) => ask(frame, READ).pipe(Effect.map((answer) => ({ answer, frame }))),
    { concurrency: "unbounded" },
  );
  const inUse = new Set<unknown>();
  for (const { answer, frame } of answers) {
    if (Option.isNone(answer)) return null;
    // The document that was handed a device has gone, and the device with it.
    if (!Array.isArray(answer.value)) frames.delete(frame);
    else for (const device of answer.value) inUse.add(device);
  }
  return BROWSER_PAGE_DEVICES.filter((device) => inUse.has(device));
});

/** A frame that is gone answers with nothing; one that is busy does not answer. */
const ask = (frame: BrowserPageFrame, script: string): Effect.Effect<Option.Option<unknown>> =>
  Effect.tryPromise(() => frame.executeJavaScript(script)).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.timeoutOption(ANSWER_WITHIN),
  );

/**
 * Runs in the page that is about to be handed a device. A page keeps its streams to itself, and
 * stopping one raises no event, so this remembers each device track the page is given and every
 * copy it makes, without holding on to any of them.
 */
function rememberDeviceTracks(property: string): void {
  if (Object.hasOwn(window, property)) return;
  const tracks = new Set<WeakRef<MediaStreamTrack>>();
  const remember = (track: MediaStreamTrack) => {
    // Canvas, Web Audio and call partners make tracks too; only a device's names its group.
    if (track.getSettings().groupId) tracks.add(new WeakRef(track));
  };
  // The request is already under way, so its promise is out of reach. Settling it reads `then`
  // from the stream it resolves with, which shows that stream before the page gets it.
  // oxlint-disable-next-line unicorn/no-thenable -- It answers undefined, so no stream is thenable.
  Object.defineProperty(MediaStream.prototype, "then", {
    configurable: true,
    get(this: MediaStream) {
      this.getTracks().forEach(remember);
      return undefined;
    },
  });
  const cloneStream = MediaStream.prototype.clone;
  MediaStream.prototype.clone = function clone(this: MediaStream) {
    const copy = cloneStream.call(this);
    copy.getTracks().forEach(remember);
    return copy;
  };
  const cloneTrack = MediaStreamTrack.prototype.clone;
  MediaStreamTrack.prototype.clone = function clone(this: MediaStreamTrack) {
    const copy = cloneTrack.call(this);
    remember(copy);
    return copy;
  };
  Object.defineProperty(window, property, {
    value: () => {
      const inUse = new Set<BrowserPageDevice>();
      for (const reference of tracks) {
        const track = reference.deref();
        if (track?.readyState === "live")
          inUse.add(track.kind === "video" ? "camera" : "microphone");
        else tracks.delete(reference);
      }
      return [...inUse];
    },
  });
}
