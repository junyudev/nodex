import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { chosenDefaultModel } from "../../shared/model-policy";
import {
  providerKeyApi,
  providerKeyBaseUrl,
  providerKeyConnectionIdOfInstanceId,
  providerKeyRecommendedModel,
  providerKeyRuntimeInstanceId,
  providerKeyTarget,
  type ProviderKeyConnection,
} from "../../shared/provider-keys";
import { AgentRuntimeSessionActivity } from "../agent-runtime/AgentRuntimeSessionActivity";
import type { probeWebSearch } from "../platform/node/ProviderKeyWebSearchProbe";
import { ApplicationSettings } from "../settings/ApplicationSettings";

/** How often one model is asked while nothing conclusive comes back, since each may cost a search. */
const MAX_ATTEMPTS = 3;

interface Request {
  readonly modelId: string;
  /** Asks even when the answer is known. */
  readonly again: boolean;
}

interface ConnectionChecks {
  readonly requests: Queue.Queue<Request>;
  /** For each listed model, the Run that last prompted a question and how many were asked. */
  readonly asked: Map<string, { readonly runId: string | null; readonly times: number }>;
}

/**
 * Finds out which models of Codex connections can search the web, by having each search once. A
 * search may be billed and a gateway can list dozens of models, so only models the person uses are
 * asked: the one new chats start on, and any other when a chat first runs on it.
 */
export const makeProviderKeyWebSearch = Effect.fn("ProviderKeyWebSearch.make")(function* (input: {
  readonly probe: typeof probeWebSearch;
  readonly record: (
    connectionId: string,
    modelId: string,
    webSearch: boolean,
  ) => Effect.Effect<void, unknown>;
}) {
  const settings = yield* ApplicationSettings;
  const activity = yield* AgentRuntimeSessionActivity;
  const connections = new Map<string, ConnectionChecks>();
  const workers = yield* FiberMap.make<string>();

  const answer = (id: string, { modelId, again }: Request) =>
    Effect.gen(function* () {
      const { providerKeys } = yield* settings.snapshot();
      const connection = providerKeys.connections.find((entry) => entry.id === id);
      const model = connection?.models.find((entry) => entry.id === modelId);
      if (!connection || !model || (model.webSearch !== undefined && !again)) return;
      const key = Redacted.value(yield* settings.providerKeySecret(id));
      const baseUrl = providerKeyBaseUrl(providerKeyTarget(connection));
      const found = yield* Effect.tryPromise((signal) =>
        input.probe({ baseUrl, model: modelId, key }, signal),
      );
      if (found !== undefined && found !== model.webSearch) yield* input.record(id, modelId, found);
    }).pipe(Effect.ignore);

  yield* activity.activityChanges.pipe(
    Stream.runForEach((change) => {
      if (change.type !== "upsert" || change.activity.activeRunId === null) return Effect.void;
      const { activeRunId: runId, model: modelId, providerInstanceId } = change.activity;
      const checks = connections.get(providerKeyConnectionIdOfInstanceId(providerInstanceId) ?? "");
      const last = checks?.asked.get(modelId);
      if (!checks || !last || last.runId === runId || last.times >= MAX_ATTEMPTS)
        return Effect.void;
      checks.asked.set(modelId, { runId, times: last.times + 1 });
      return Queue.offer(checks.requests, { modelId, again: false });
    }),
    Effect.forkScoped({ startImmediately: true }),
  );

  const stop = (id: string) =>
    Effect.suspend(() => {
      connections.delete(id);
      return FiberMap.remove(workers, id);
    });

  return {
    /** Drops what was being asked about a connection that is gone. */
    stop,
    /**
     * Starts over on a saved connection with the model its new chats start on. `again` also asks
     * about every model that has an answer, which stands until a new one replaces it.
     */
    start: Effect.fn("ProviderKeyWebSearch.start")(function* (
      connection: ProviderKeyConnection,
      { again = false }: { readonly again?: boolean } = {},
    ) {
      const { id, agent, enabled, models, preset } = connection;
      yield* stop(id);
      if (!enabled || providerKeyApi(agent) !== "responses") return;
      const { modelPolicy } = yield* settings.snapshot();
      const chosen = chosenDefaultModel(modelPolicy, {
        instanceId: providerKeyRuntimeInstanceId(connection),
        driver: agent,
      });
      const modelIds = models.map((model) => model.id);
      const first =
        chosen && modelIds.includes(chosen)
          ? chosen
          : providerKeyRecommendedModel(preset, modelIds);
      const checks: ConnectionChecks = {
        // Room for every question these models can prompt, so asking never waits or drops one.
        requests: yield* Queue.bounded<Request>(models.length * MAX_ATTEMPTS),
        asked: new Map(),
      };
      for (const model of models) {
        const now = model.id === first || (again && model.webSearch !== undefined);
        checks.asked.set(model.id, { runId: null, times: now ? 1 : 0 });
        if (now) yield* Queue.offer(checks.requests, { modelId: model.id, again });
      }
      connections.set(id, checks);
      // One question at a time, so a connection never searches for several models at once.
      yield* FiberMap.run(
        workers,
        id,
        Stream.fromQueue(checks.requests).pipe(Stream.runForEach((request) => answer(id, request))),
      );
    }),
  };
});
