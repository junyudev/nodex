import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { BootstrapRuntimeEvent } from "../bootstrap-events";
import type { MainApplicationError } from "./MainExit";
import type { MainShutdownReason } from "./MainShutdown";

export { MainApplicationError } from "./MainExit";

/** A fully acquired desktop application. Layer acquisition is the readiness boundary. */
export class MainApplication extends Context.Service<
  MainApplication,
  {
    readonly activate: Effect.Effect<void, MainApplicationError>;
    readonly confirmQuit?: Effect.Effect<boolean>;
    readonly handleBootstrapEvent: (
      event: BootstrapRuntimeEvent,
    ) => Effect.Effect<void, MainApplicationError>;
    /**
     * Finish renderer persistence while its application services are still admitted. The reason
     * is null when the application closes because it failed: nothing will ever request a shutdown.
     */
    readonly prepareShutdown: (reason: MainShutdownReason | null) => Effect.Effect<void>;
    /** Optional OS handoff, invoked only after the entire application Scope has closed. */
    readonly completeShutdown?: Effect.Effect<void>;
    readonly readiness: "ready" | "startup-failed";
  }
>()("nodex/main/app/MainApplication") {}
