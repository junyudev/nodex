import type { IpcMainInvokeEvent } from "electron";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Redacted from "effect/Redacted";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import type { z } from "zod";
import {
  isProviderKeyMarkUpdate,
  providerKeyApi,
  providerKeyBaseUrl,
  providerKeyDiscoversEfforts,
  providerKeyTarget,
  ProviderKeyConnectInputSchema,
  ProviderKeyIdInputSchema,
  ProviderKeyUpdateInputSchema,
  type ProviderKeyConnection,
  type ProviderKeyResult,
  type ProviderKeySettings,
} from "../../../shared/provider-keys";
import { AgentRuntimeProviderConfiguration } from "../../agent-runtime/AgentRuntimeProviderConfiguration";
import { MainConfig } from "../../app/MainConfig";
import { safeBroadcastToWindows } from "../../ipc-safe-send";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { probeGatewayEfforts } from "../../platform/node/ProviderKeyEffortProbe";
import { providerKeyModelDiscovery } from "../../platform/node/ProviderKeyModelDiscovery";
import { makeProviderKeys } from "../../provider-keys/ProviderKeys";
import { ApplicationSettings } from "../../settings/ApplicationSettings";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

export const make = (
  discover = providerKeyModelDiscovery(),
  probe: typeof probeGatewayEfforts = probeGatewayEfforts,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const settings = yield* ApplicationSettings;
      const runtime = yield* AgentRuntimeProviderConfiguration;
      const config = yield* MainConfig;
      const ipc = yield* ElectronIpc;
      const windows = yield* WindowRuntime;
      const keys = makeProviderKeys(settings, discover);
      // Serialize the check, save and publication across windows; a late refresh cannot overwrite a new key.
      const writes = yield* Semaphore.make(1);
      const trusted = (event: IpcMainInvokeEvent) =>
        Effect.try({
          try: () =>
            requireTrustedAppRendererSender(event, "API key connections", config.rendererUrl),
          catch: () => new Error("API key connections require a trusted Nodex window."),
        });
      const parse = <A>(schema: z.ZodType<A>, input: unknown) =>
        Effect.suspend(() => {
          const parsed = schema.safeParse(input);
          // Validation errors can contain submitted input, including the key.
          return parsed.success
            ? Effect.succeed(parsed.data)
            : Effect.fail(new Error("Check the API key connection fields and try again."));
        });
      const broadcast = (snapshot: ProviderKeySettings) =>
        Effect.sync(() => {
          safeBroadcastToWindows(windows.all(), "provider-keys:changed", [snapshot]);
        });
      const publish = (snapshot: ProviderKeySettings) =>
        runtime.refresh.pipe(
          Effect.catch(() =>
            Effect.logWarning(
              "API key connections were saved; execution configuration could not refresh.",
            ),
          ),
          Effect.andThen(broadcast(snapshot)),
        );
      const probes = yield* FiberMap.make<string>();
      const schedule = Effect.fn("ProviderKeys.scheduleEffortDiscovery")(function* (
        connection: ProviderKeyConnection,
      ) {
        const { id } = connection;
        yield* FiberMap.remove(probes, id);
        if (!connection.enabled) return;
        const pending = connection.models.filter(
          (model) =>
            providerKeyDiscoversEfforts(connection, model) &&
            // Finding no levels is cheap to ask again, and a gateway can start offering them.
            !model.requestEfforts?.length,
        );
        if (!pending.length) return;
        const api = providerKeyApi(connection.agent);
        const baseUrl = providerKeyBaseUrl(providerKeyTarget(connection));
        const discoverEfforts = Effect.gen(function* () {
          const key = Redacted.value(yield* settings.providerKeySecret(id));
          // Publish per model so an extensive catalog never holds up the first composer.
          const retry: typeof pending = [];
          for (const pass of [pending, retry] as const) {
            if (!pass.length) break;
            if (pass === retry) yield* Effect.sleep("30 seconds");
            for (const model of pass) {
              const found = yield* Effect.tryPromise((signal) =>
                probe({ api, baseUrl, model: model.id, key }, signal),
              ).pipe(Effect.catch(() => Effect.succeed(undefined)));
              if (found === undefined) {
                if (pass !== retry) retry.push(model);
                continue;
              }
              if (model.requestEfforts && !found.requestEfforts?.length) continue;
              yield* writes.withPermit(
                Effect.gen(function* () {
                  const current = (yield* keys.read).connections.find((entry) => entry.id === id);
                  if (!current?.enabled) return;
                  const models = current.models.map((entry) =>
                    entry.id === model.id ? { ...entry, ...found } : entry,
                  );
                  const saved = yield* settings.update({
                    type: "update-provider-keys",
                    input: { connection: { ...current, models } },
                  });
                  yield* publish(saved.providerKeys);
                }),
              );
            }
          }
        });
        yield* FiberMap.run(probes, id, discoverEfforts.pipe(Effect.ignore));
      });
      const publishResult = (result: ProviderKeyResult) =>
        result.ok
          ? publish(result.settings).pipe(
              Effect.andThen(
                Effect.forEach(
                  result.settings.connections.filter(
                    (connection) => connection.id === result.connectionId,
                  ),
                  schedule,
                  { discard: true },
                ),
              ),
            )
          : Effect.void;
      yield* keys.read.pipe(
        Effect.flatMap((snapshot) =>
          Effect.forEach(snapshot.connections, schedule, { discard: true }),
        ),
        Effect.ignore,
      );

      yield* ipc.handleQuery("provider-keys:read", (event) =>
        trusted(event).pipe(Effect.andThen(keys.read)),
      );
      yield* ipc.handlePlainCommand("provider-keys:connect", (event, input) =>
        trusted(event).pipe(
          Effect.andThen(parse(ProviderKeyConnectInputSchema, input)),
          Effect.flatMap((parsed) =>
            writes.withPermit(keys.connect(parsed).pipe(Effect.tap(publishResult))),
          ),
        ),
      );
      yield* ipc.handlePlainCommand("provider-keys:update", (event, input) =>
        trusted(event).pipe(
          Effect.andThen(parse(ProviderKeyUpdateInputSchema, input)),
          Effect.flatMap((parsed) =>
            writes.withPermit(
              keys
                .update(parsed)
                .pipe(
                  Effect.tap((result) =>
                    result.ok && isProviderKeyMarkUpdate(parsed)
                      ? broadcast(result.settings)
                      : publishResult(result),
                  ),
                ),
            ),
          ),
        ),
      );
      yield* ipc.handlePlainCommand("provider-keys:refresh-models", (event, input) =>
        trusted(event).pipe(
          Effect.andThen(parse(ProviderKeyIdInputSchema, input)),
          Effect.flatMap(({ id }) =>
            writes.withPermit(keys.refreshModels(id).pipe(Effect.tap(publishResult))),
          ),
        ),
      );
      yield* ipc.handlePlainCommand("provider-keys:remove", (event, input) =>
        trusted(event).pipe(
          Effect.andThen(parse(ProviderKeyIdInputSchema, input)),
          Effect.flatMap(({ id }) =>
            writes.withPermit(
              keys.remove(id).pipe(
                Effect.tap(() => FiberMap.remove(probes, id)),
                Effect.tap(publish),
              ),
            ),
          ),
        ),
      );
    }),
  );

export const live = make();
