import { randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MainConfig } from "../app/MainConfig";
import { MainApplicationError } from "../app/MainExit";
import { MainShutdown } from "../app/MainShutdown";
import { getLogger } from "../logging/logger";
import { BackgroundHostPlatform } from "../platform/node/BackgroundHostPlatform";
import {
  HostLeaseHeldError,
  openHostLease,
  readHostLeaseHolder,
} from "../platform/node/HostServePlatform";
import { nodexCliPaths } from "../platform/node/NodexCliBootstrap";
import { ApplicationInitializationRuntime } from "./ApplicationInitializationRuntime";
import { claimHostLease } from "./HostHandover";

const logger = getLogger({ component: "desktop-host-lease" });

/**
 * Desktop owns its Profile's execution only while it holds the Profile's Host lease. It takes the
 * lease before its Core starts and keeps it until Core, producers and the Agent Runtime stopped.
 */
export class DesktopHostLease extends Context.Service<
  DesktopHostLease,
  {
    /** A background Host had the Profile when Nodex opened and handed it back. */
    readonly tookOver: boolean;
  }
>()("nodex/main/host-runtime/DesktopHostLease") {}

const startupError = (operation: string) => (cause: unknown) =>
  new MainApplicationError({ phase: "startup", operation, cause });

export const live: Layer.Layer<
  DesktopHostLease,
  MainApplicationError,
  MainConfig | MainShutdown | ApplicationInitializationRuntime | BackgroundHostPlatform
> = Layer.effect(
  DesktopHostLease,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const shutdown = yield* MainShutdown;
    const initialization = yield* ApplicationInitializationRuntime;
    const background = yield* BackgroundHostPlatform;
    const instance = randomBytes(16).toString("hex");
    const open = Effect.tryPromise({
      try: () =>
        openHostLease({
          cli: nodexCliPaths(config).executable,
          coreHome: config.nodexHome,
          instance,
          pid: process.pid,
          environment: config.environment,
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) =>
        cause instanceof HostLeaseHeldError
          ? Effect.succeed(null)
          : Effect.fail(startupError("host-lease")(cause)),
      ),
    );
    // Each attempt is atomic with its release, so a lease is never held without one; waiting
    // between attempts stays interruptible when the person quits during a takeover.
    const attempt = Effect.uninterruptible(
      open.pipe(
        Effect.tap((lease) =>
          lease ? Effect.addFinalizer(() => Effect.promise(lease.close)) : Effect.void,
        ),
      ),
    );
    const claimed = yield* claimHostLease({
      acquire: attempt,
      holder: Effect.promise(() => readHostLeaseHolder(config.nodexHome)),
      beginTakeover: Effect.sync(() =>
        logger.info("Taking over from Agents working in the background"),
      ).pipe(Effect.andThen(initialization.markTakingOver)),
      requestStop: (holder) =>
        background
          .requestStop(holder)
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                logger.warn("Could not ask the background Host to stop", { error }),
              ),
            ),
          ),
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "HostTakeoverError" ? startupError("host-takeover")(error) : error,
      ),
    );
    if (claimed.tookOver) logger.info("Agents working in the background handed the Profile back");
    // Whatever started the last background Host must not start it again while Desktop owns it.
    yield* background.retire.pipe(
      Effect.catch((error) =>
        Effect.sync(() => logger.warn("Could not retire the background Host job", { error })),
      ),
      Effect.forkScoped,
    );
    // Release closes this watcher before the lease, so only a lease lost while running ends here.
    yield* Effect.promise(() => claimed.lease.closed).pipe(
      Effect.andThen(
        shutdown.request({
          _tag: "RuntimeFatal",
          subsystem: "host-lease",
          cause: new Error("The Profile's Host lease ended while Nodex owned it"),
        }),
      ),
      Effect.forkScoped,
    );
    return { tookOver: claimed.tookOver };
  }),
);
