import * as MessageDeliveryTiming from "../orchestration-v2/MessageDeliveryTiming.ts";
import * as ExecutionPause from "../orchestration-v2/ExecutionPauseState.ts";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import { ClaudePredictions, makeClaudePredictions } from "../orchestration-v2/ClaudePredictions.ts";
import * as Host from "./Host.ts";
import * as Runtime from "./Runtime.ts";
import * as RunAdmission from "../orchestration-v2/RunAdmission.ts";
import * as Service from "./Service.ts";
import { Readers } from "./Readers.ts";
import * as Bridge from "./HostBridge.ts";
import { reapDesktopReplProcesses } from "../desktopTools/ReplProcess.ts";
import * as RuntimeHomeLease from "../platform/node/RuntimeHomeLease.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as ProviderEventIngestor from "../orchestration-v2/ProviderEventIngestor.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as NodeServices from "../platform/node/NodeServices.ts";
import type { AgentRuntimeConfiguration, AgentRuntimeNotification } from "./Interface.ts";

/** One host Layer reference guarantees one SQL writer, registry and provider request queue. */
export const layer = (
  configuration: AgentRuntimeConfiguration,
  notify: (notification: AgentRuntimeNotification) => Effect.Effect<void>,
) => {
  const identity = Environment.layerIdentity.pipe(
    Layer.provide(Runtime.layerConfiguration(configuration)),
    Layer.provide(NodeServices.layer),
  );
  const bridge = Bridge.layer(configuration, notify).pipe(
    Layer.provide(identity),
    Layer.provide(NodeServices.layer),
  );
  const analytics = AnalyticsService.layerFromHost((name, properties) =>
    notify({ type: "product-analytics", name, properties }),
  );
  const executionAnalytics = Layer.merge(
    ProviderEventIngestor.layerAnalytics,
    MessageDeliveryTiming.layer,
  ).pipe(Layer.provide(analytics));
  const host = Host.layer(configuration).pipe(
    Layer.provide(Bridge.layerExecutionHost.pipe(Layer.provide(bridge))),
    Layer.provide(executionAnalytics),
  );
  const startup = Layer.effectDiscard(
    RunAdmission.configure(configuration.automaticWorkAtOnce ?? 4).pipe(
      Effect.andThen(ExecutionPause.initialize(configuration.pausedThreadIds ?? [])),
      Effect.andThen(RunAdmission.restore()),
      Effect.andThen(Runtime.acquireExecution),
      // Acquired last to be released first, before work stops and sessions close.
      Effect.andThen(Effect.service(Bridge.HostBridge)),
      Effect.andThen((bridge) => Effect.addFinalizer(() => bridge.leave)),
    ),
  ).pipe(Layer.provideMerge(host), Layer.provide(bridge));
  return Layer.merge(
    Service.layer(notify),
    // The process attaches its request admission to the reader route once it serves requests.
    Layer.effect(Readers, Effect.service(Readers)),
  ).pipe(
    Layer.provide(startup),
    Layer.provide(
      Layer.sync(ClaudePredictions, () =>
        makeClaudePredictions(configuration.composerPredictions === true, (threadId) =>
          notify({ type: "prediction.changed", threadId }),
        ),
      ),
    ),
    Layer.provideMerge(bridge),
    Layer.provide(
      Layer.effectDiscard(
        RuntimeHomeLease.acquire(configuration.home).pipe(
          Effect.andThen(Effect.tryPromise(() => reapDesktopReplProcesses(configuration.home))),
        ),
      ),
    ),
  );
};
