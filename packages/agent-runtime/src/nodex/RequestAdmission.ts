import * as Schema from "effect/Schema";
import { NoWritingAgentError } from "../textGeneration/NoWritingAgentError.ts";
import { acpFailure } from "./AcpFailures.ts";
import { ModelPolicyError } from "./ModelPolicy.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import { READER_THREAD_MISSING } from "./ReaderProtocol.ts";
import type { AgentRuntimeClient } from "./Service.ts";
import { agentRuntimeRequestClass, isAgentRuntimeCancellableRequest } from "./WatchedReads.ts";
import type { AgentModRef, AgentRuntimeRequestClass, AgentRuntimeResponse } from "./Interface.ts";

/** Per request class: running requests from every origin share these slots. */
const MAX_ACTIVE_REQUESTS = 32;
/** Per origin: a window's reads can never fill the queue the Host's commands wait in. */
const MAX_WAITING_REQUESTS = 128;

/**
 * Where one request came from: the Host over its private pipe or a window over its reader.
 * Request ids are the origin's own, so two origins may use the same id.
 */
export interface RequestOrigin {
  readonly key: string;
  /** Receives the observations the origin's requests open; absent for the Host. */
  readonly client?: AgentRuntimeClient;
  /** Delivers a reply. A rejection means the origin is lost; see `lost`. */
  readonly reply: (response: AgentRuntimeResponse) => Promise<void>;
}

/** The failure's own tag, so the host can tell engine errors apart without parsing text. */
const errorIdentity = (
  error: unknown,
): {
  readonly tag?: string;
  readonly reason?: string;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly message?: string;
  readonly heldBy?: readonly AgentModRef[];
} => {
  let current = error;
  let threadMissing = false;
  for (let depth = 0; depth < 16 && current instanceof Error; depth++, current = current.cause) {
    if (Schema.is(ModelPolicyError)(current) || Schema.is(NoWritingAgentError)(current))
      return { tag: current._tag, code: current.code, message: current.message, retryable: false };
    threadMissing ||= Schema.is(ProjectionStoreThreadNotFoundError)(current);
  }
  for (const candidate of [error, error instanceof Error ? error.cause : undefined])
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      "_tag" in candidate &&
      typeof candidate._tag === "string"
    )
      return {
        tag: candidate._tag,
        ...("reason" in candidate && typeof candidate.reason === "string"
          ? { reason: candidate.reason }
          : {}),
        ...(Schema.is(OrchestratorDispatchError)(candidate) && candidate.heldBy !== undefined
          ? { heldBy: candidate.heldBy }
          : {}),
        ...(threadMissing ? { code: READER_THREAD_MISSING } : {}),
      };
  return {};
};

type Envelope = {
  readonly id?: string;
  readonly method?: string;
  readonly input?: { readonly subscriptionId?: unknown };
  readonly class?: unknown;
} | null;

interface Admitted {
  readonly request: unknown;
  readonly origin: RequestOrigin;
}

const envelopeOf = (request: unknown) => request as Envelope;
const classOf = (request: unknown) => agentRuntimeRequestClass(envelopeOf(request)?.class);
const isObservation = (method: string | undefined) =>
  method === "events.observe" || method === "execution.observe";

/**
 * One admission for every origin: each request class has bounded running slots shared by the
 * Host and every reader, and each origin waits in its own bounded queue, first come first served.
 */
export const makeRequestAdmission = (options: {
  /** The process owns cancellation of work it started. */
  readonly start: (
    request: unknown,
    origin: RequestOrigin,
    cancellable: boolean,
  ) => { readonly result: Promise<unknown>; readonly cancel: (() => void) | undefined };
  readonly closing: () => boolean;
  /** An origin could not take its reply. */
  readonly lost: (error: unknown) => Promise<void>;
  readonly report: (active: number, waiting: number) => void;
}) => {
  const active = new Set<Promise<void>>();
  // Each class has its own slots, so background work never holds the ones a person needs.
  const running: Record<AgentRuntimeRequestClass, number> = { interactive: 0, background: 0 };
  const waiting: Admitted[] = [];
  const keyOf = (origin: RequestOrigin, id: string) => JSON.stringify([origin.key, id]);
  const cancellable = new Map<string, () => void>();
  const observing = new Map<string, Promise<unknown>>();
  const report = () => options.report(active.size, waiting.length);
  const nextWaiting = (requestClass: AgentRuntimeRequestClass) => {
    const index = waiting.findIndex((entry) => classOf(entry.request) === requestClass);
    return index < 0 ? undefined : waiting.splice(index, 1)[0];
  };
  const takeWaiting = (
    origin: RequestOrigin,
    id: string,
    matches: (method: string | undefined) => boolean,
  ) => {
    const index = waiting.findIndex((entry) => {
      const queued = envelopeOf(entry.request);
      return entry.origin === origin && queued?.id === id && matches(queued?.method);
    });
    if (index < 0) return false;
    waiting.splice(index, 1);
    report();
    return true;
  };

  const execute = async ({ request, origin }: Admitted) => {
    const envelope = envelopeOf(request);
    const key = typeof envelope?.id === "string" ? keyOf(origin, envelope.id) : undefined;
    let cancel: (() => void) | undefined;
    try {
      const subscriptionId = envelope?.input?.subscriptionId;
      if (envelope?.method === "events.unobserve" && typeof subscriptionId === "string") {
        // An abandoned observe can still be queued or running when its release arrives.
        if (takeWaiting(origin, subscriptionId, isObservation))
          await origin.reply({
            id: subscriptionId,
            success: false,
            error: { message: "Observation cancelled" },
          });
        await observing.get(keyOf(origin, subscriptionId))?.catch(() => {});
      }
      const started = options.start(
        request,
        origin,
        key !== undefined && isAgentRuntimeCancellableRequest(envelope?.method),
      );
      const operation = started.result;
      cancel = started.cancel;
      if (key !== undefined && cancel) cancellable.set(key, cancel);
      const observeKey = isObservation(envelope?.method) ? key : undefined;
      if (observeKey !== undefined) observing.set(observeKey, operation);
      const output = await operation.finally(() => {
        if (observeKey !== undefined) observing.delete(observeKey);
      });
      await origin.reply({ id: envelope?.id ?? "", success: true, output });
    } catch (error) {
      const identity = errorIdentity(error);
      const acp =
        envelope?.method?.startsWith("acp.") || envelope?.method?.startsWith("providers.auth.")
          ? acpFailure(error)
          : undefined;
      await origin.reply({
        id: envelope?.id ?? "",
        success: false,
        error: {
          message: acp?.message ?? (error instanceof Error ? error.message : String(error)),
          ...(acp ? { acp } : {}),
          ...identity,
        },
      });
    } finally {
      if (key !== undefined && cancel && cancellable.get(key) === cancel) cancellable.delete(key);
    }
  };

  /** Runs a request now, outside the bounded slots' admission. */
  const launch = (request: unknown, origin: RequestOrigin) => {
    const requestClass = classOf(request);
    running[requestClass] += 1;
    const task = execute({ request, origin })
      .catch(options.lost)
      .finally(() => {
        active.delete(task);
        running[requestClass] -= 1;
        const next =
          options.closing() || running[requestClass] >= MAX_ACTIVE_REQUESTS
            ? undefined
            : nextWaiting(requestClass);
        if (next !== undefined) launch(next.request, next.origin);
        else report();
      });
    active.add(task);
    report();
  };

  /** Admits a request to a slot of its class, its origin's queue, or refuses it. */
  const submit = async (request: unknown, origin: RequestOrigin): Promise<void> => {
    const envelope = envelopeOf(request);
    // Releasing observers or revoking a window must still work at capacity.
    if (envelope?.method === "events.unobserve" || envelope?.method === "readers.revoke")
      return launch(request, origin);
    const refuse = (message: string) =>
      origin.reply({ id: envelope?.id ?? "", success: false, error: { message } });
    if (options.closing()) return refuse("Agent Runtime is shutting down.");
    if (running[classOf(request)] < MAX_ACTIVE_REQUESTS) return launch(request, origin);
    if (waiting.filter((entry) => entry.origin === origin).length < MAX_WAITING_REQUESTS) {
      waiting.push({ request, origin });
      report();
      return;
    }
    return refuse("Agent Runtime command queue is full.");
  };

  return {
    submit,
    launch,
    /** Abandons a cancellable request, whether it is still waiting or already running. */
    cancel: async (id: string, origin: RequestOrigin) => {
      cancellable.get(keyOf(origin, id))?.();
      if (takeWaiting(origin, id, isAgentRuntimeCancellableRequest))
        await origin.reply({ id, success: false, error: { message: "Request cancelled" } });
    },
    /** Drops what a lost origin still has waiting; what it has running settles unread. */
    forget: (origin: RequestOrigin) => {
      for (let index = waiting.length - 1; index >= 0; index--)
        if (waiting[index]!.origin === origin) waiting.splice(index, 1);
      report();
    },
    settled: () => Promise.allSettled(active),
  };
};

export type RequestAdmission = ReturnType<typeof makeRequestAdmission>;
