import { hostCapabilities } from "../../shared/host-capabilities";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { DesktopCapturerSource } from "electron";
import type {
  CodexComposerAppshotContext,
  CodexComposerAppshotTarget,
  CodexComposerAppshotTargetResult,
} from "../../shared/types";
import { MainConfig } from "../app/MainConfig";
import {
  createComposerAppshotImageName,
  findComposerAppshotSource,
  makeComposerAppshotLivePlatform,
  resolveComposerAppshotCaptureSize,
  resolveComposerAppshotWindowTitle,
  type AppshotWindowCapture,
  type ComposerAppshotHelperTarget,
  type ComposerAppshotPlatform,
} from "../composer-appshot-platform";
import { getLogger } from "../logging/logger";

const TARGET_HANDLE_LIMIT = 8;

interface StoredComposerAppshotTarget {
  readonly id: string;
  readonly target: ComposerAppshotHelperTarget;
  readonly iconSmallDataUrl: string | null;
}

/** Offered windows by target id, oldest first. */
type ComposerAppshotTargets = ReadonlyMap<string, StoredComposerAppshotTarget>;

export class ComposerAppshotRuntimeError extends Schema.TaggedError<ComposerAppshotRuntimeError>()(
  "ComposerAppshotRuntimeError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export class ComposerAppshotRuntime extends Context.Service<
  ComposerAppshotRuntime,
  {
    readonly readTarget: Effect.Effect<
      CodexComposerAppshotTargetResult,
      ComposerAppshotRuntimeError
    >;
    readonly capture: (
      targetId: string,
    ) => Effect.Effect<CodexComposerAppshotContext, ComposerAppshotRuntimeError>;
    /** Names the window behind Nodex without reading what it shows; null when there is none. */
    readonly findWindow: Effect.Effect<
      ComposerAppshotHelperTarget | null,
      ComposerAppshotRuntimeError
    >;
    /** Saves that window's picture to the path and reads its text, without storing either here. */
    readonly captureWindow: (
      target: ComposerAppshotHelperTarget,
      picturePath: string,
    ) => Effect.Effect<AppshotWindowCapture, ComposerAppshotRuntimeError>;
  }
>()("nodex/main/host-runtime/ComposerAppshotRuntime") {}

const toPublicTarget = (stored: StoredComposerAppshotTarget): CodexComposerAppshotTarget => ({
  id: stored.id,
  appName: stored.target.name,
  bundleIdentifier: stored.target.bundleIdentifier,
  windowTitle: stored.target.windowTitle,
  iconSmallDataUrl: stored.iconSmallDataUrl,
});

export const liveWithPlatform = (
  platform: ComposerAppshotPlatform,
): Layer.Layer<ComposerAppshotRuntime> =>
  Layer.effect(
    ComposerAppshotRuntime,
    Effect.gen(function* () {
      const logger = getLogger({ subsystem: "composer", component: "appshot-runtime" });
      const targets = yield* Ref.make<ComposerAppshotTargets>(new Map());

      const error = (operation: string, cause: unknown) =>
        new ComposerAppshotRuntimeError({ operation, cause });
      const fromPlatformPromise = <A>(
        operation: string,
        run: (signal: AbortSignal) => Promise<A>,
      ) =>
        Effect.tryPromise({
          try: run,
          catch: (cause) => error(operation, cause),
        });
      const available = Effect.gen(function* () {
        if (!hostCapabilities(platform.platform).appshot) return false;
        return yield* Effect.try({
          try: platform.helperAvailable,
          catch: (cause) => error("check-availability", cause),
        });
      });

      const findTarget = Effect.gen(function* () {
        const target = yield* fromPlatformPromise("find-window-behind", platform.findWindowBehind);
        if (!target) return null;
        return yield* Ref.modify(targets, (current) => {
          const existing = [...current.values()].find(
            (stored) =>
              stored.target.processIdentifier === target.processIdentifier &&
              stored.target.windowId === target.windowId,
          );
          const stored: StoredComposerAppshotTarget = {
            id: existing?.id ?? platform.createId(),
            target,
            iconSmallDataUrl: existing?.iconSmallDataUrl ?? null,
          };
          const next = new Map(current);
          next.delete(stored.id);
          next.set(stored.id, stored);
          for (const oldest of next.keys()) {
            if (next.size <= TARGET_HANDLE_LIMIT) break;
            next.delete(oldest);
          }
          return [stored, next] as const;
        });
      });

      const listWindowSources = (
        thumbnailSize: { readonly width: number; readonly height: number },
        operation: string,
      ): Effect.Effect<readonly DesktopCapturerSource[], ComposerAppshotRuntimeError> =>
        fromPlatformPromise(operation, () => platform.listWindowSources(thumbnailSize));

      const hydrateTargetIcon = (
        stored: StoredComposerAppshotTarget,
      ): Effect.Effect<StoredComposerAppshotTarget> => {
        if (stored.iconSmallDataUrl) return Effect.succeed(stored);
        return Effect.gen(function* () {
          const sources = yield* listWindowSources({ width: 0, height: 0 }, "read-target-icon");
          const source = findComposerAppshotSource(sources, stored.target);
          const iconSmallDataUrl =
            source?.appIcon && !source.appIcon.isEmpty()
              ? source.appIcon.resize({ width: 32, height: 32 }).toDataURL()
              : null;
          if (!iconSmallDataUrl) return stored;
          const hydrated = { ...stored, iconSmallDataUrl };
          yield* Ref.update(targets, (current) =>
            current.has(stored.id) ? new Map(current).set(stored.id, hydrated) : current,
          );
          return hydrated;
        }).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => {
              logger.debug("Could not resolve the Appshot target icon", { error: failure.cause });
              return stored;
            }),
          ),
        );
      };

      const readTarget = Effect.gen(function* () {
        if (!(yield* available)) return { available: false, target: null } as const;
        const target = yield* findTarget;
        if (!target) return { available: true, target: null } as const;
        const hydrated = yield* hydrateTargetIcon(target);
        return { available: true, target: toPublicTarget(hydrated) } as const;
      });

      const capture = Effect.fn("ComposerAppshotRuntime.capture")(function* (targetId: string) {
        if (!(yield* available)) {
          return yield* error("capture", new Error("Appshots are unavailable on this device"));
        }
        const stored = (yield* Ref.get(targets)).get(targetId);
        if (!stored) {
          return yield* error("capture", new Error("The Appshot target is no longer available"));
        }
        const thumbnailSize = yield* Effect.try({
          try: () =>
            resolveComposerAppshotCaptureSize({
              bounds: stored.target.bounds,
              scaleFactor: platform.displayScaleFactor(stored.target.bounds),
            }),
          catch: (cause) => error("resolve-capture-size", cause),
        });
        const [sources, axTree] = yield* Effect.all(
          [
            listWindowSources(thumbnailSize, "capture-window"),
            fromPlatformPromise("read-window-content", (signal) =>
              platform.readWindowContent(stored.target, signal),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const source = findComposerAppshotSource(sources, stored.target);
        if (!source || source.thumbnail.isEmpty()) {
          return yield* error(
            "capture-window",
            new Error(
              "Unable to capture this window. Allow Screen Recording for Nodex and try again.",
            ),
          );
        }
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.try({
          try: (): CodexComposerAppshotContext => {
            const imageDataUrl = source.thumbnail.toDataURL();
            if (!imageDataUrl.startsWith("data:image/")) {
              throw new Error("The Appshot capture returned an invalid image");
            }
            const appIconDataUrl =
              source.appIcon && !source.appIcon.isEmpty()
                ? source.appIcon.toDataURL()
                : stored.iconSmallDataUrl;
            return {
              id: platform.createId(),
              appName: stored.target.name,
              bundleIdentifier: stored.target.bundleIdentifier,
              windowTitle: resolveComposerAppshotWindowTitle({
                axTree,
                fallback: stored.target.windowTitle,
              }),
              axTree,
              imageName: createComposerAppshotImageName(stored.target.name, now),
              imageDataUrl,
              appIconDataUrl,
            };
          },
          catch: (cause) => error("build-capture", cause),
        });
      });

      const findWindow = Effect.gen(function* () {
        if (!(yield* available)) return null;
        return yield* fromPlatformPromise("find-window-behind", platform.findWindowBehind);
      });

      const captureWindow = (target: ComposerAppshotHelperTarget, picturePath: string) =>
        fromPlatformPromise("capture-window", (signal) =>
          platform.captureWindow(target, picturePath, signal),
        );

      return ComposerAppshotRuntime.of({ capture, captureWindow, findWindow, readTarget });
    }),
  );

export const live: Layer.Layer<ComposerAppshotRuntime, never, MainConfig> = Layer.unwrap(
  MainConfig.use((config) =>
    Effect.succeed(
      liveWithPlatform(
        makeComposerAppshotLivePlatform({
          configuredHelperPath: config.composerAppshotHelperPath,
          isPackaged: config.isPackaged,
          platform: config.platform,
          projectRootPath: config.projectRootPath,
          resourcesPath: config.resourcesPath,
        }),
      ),
    ),
  ),
);
