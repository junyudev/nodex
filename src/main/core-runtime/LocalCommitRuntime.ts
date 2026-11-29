import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { CoreProjectionEffect } from "../../shared/projection-stream";
import type {
  CoreAuthorizedDeliveryAtom,
  CoreAuthorizedDeliveryPacket,
  CoreStreamCheckpoint,
} from "../core-client/types";

export type LocalCommitIngress = "projection_live" | "tailer";
export type LocalCommitLaneKind = "document" | "projection" | "notification";
export type LocalCommitStreamResetReason = "event_gap" | "reconnect" | "store_epoch_changed";

export type LocalCommitAdmission =
  | { readonly kind: "accepted"; readonly key: string }
  | { readonly kind: "duplicate"; readonly key: string }
  | { readonly kind: "enriched"; readonly key: string };

export interface LocalCommitDeliveryError {
  readonly lane: LocalCommitLaneKind;
  readonly laneKey: string;
  readonly packet: CoreAuthorizedDeliveryPacket;
  readonly error: unknown;
}

export class LocalCommitRuntimeError extends Schema.TaggedError<LocalCommitRuntimeError>()(
  "LocalCommitRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface LocalCommitRuntimeOptions {
  readonly onDocument: (
    packet: CoreAuthorizedDeliveryPacket,
    documentId: string,
    ingress: LocalCommitIngress,
  ) => Effect.Effect<void, LocalCommitRuntimeError>;
  readonly onProjection: (
    packet: CoreAuthorizedDeliveryPacket,
    effect: CoreProjectionEffect,
    ingress: LocalCommitIngress,
  ) => Effect.Effect<void, LocalCommitRuntimeError>;
  readonly onNotification: (
    packet: CoreAuthorizedDeliveryPacket,
    atom: CoreAuthorizedDeliveryAtom,
    ingress: LocalCommitIngress,
  ) => Effect.Effect<void, LocalCommitRuntimeError>;
  readonly onError?: (failure: LocalCommitDeliveryError) => Effect.Effect<void>;
  readonly expectedLibraryId: string;
  readonly expectedStoreEpoch: string;
  readonly maxRememberedCommits?: number;
  readonly maxDeliveryAttempts?: number;
  readonly maxPendingDeliveries?: number;
}

export interface LocalCommitRuntimeDiagnostics {
  readonly rememberedCommits: number;
  readonly activeLanes: Readonly<Record<LocalCommitLaneKind, number>>;
  readonly pendingDeliveries: number;
  readonly checkpoint: CoreStreamCheckpoint | null;
  readonly lastResetReason: LocalCommitStreamResetReason | null;
}

export class LocalCommitRuntime extends Context.Service<
  LocalCommitRuntime,
  {
    readonly admit: (
      packet: CoreAuthorizedDeliveryPacket,
      ingress: LocalCommitIngress,
    ) => Effect.Effect<LocalCommitAdmission, LocalCommitRuntimeError>;
    readonly admitAndWait: (
      packet: CoreAuthorizedDeliveryPacket,
      ingress: "tailer",
    ) => Effect.Effect<LocalCommitAdmission, LocalCommitRuntimeError>;
    readonly diagnostics: Effect.Effect<LocalCommitRuntimeDiagnostics>;
    readonly observeCheckpoint: (
      checkpoint: CoreStreamCheckpoint,
    ) => Effect.Effect<void, LocalCommitRuntimeError>;
    readonly resetStream: (reason: LocalCommitStreamResetReason) => Effect.Effect<void>;
  }
>()("nodex/main/core-runtime/LocalCommitRuntime") {}

interface ResourceClaim {
  readonly key: string;
  readonly fingerprint: string;
}

interface RememberedResource {
  readonly completion: Deferred.Deferred<void, LocalCommitRuntimeError>;
  readonly fingerprint: string;
  readonly status: "in_flight" | "completed";
  readonly token: number;
}

interface AdmittedClaim extends ResourceClaim {
  readonly completion: Deferred.Deferred<void, LocalCommitRuntimeError>;
  readonly token: number;
}

interface DocumentDelivery {
  readonly documentId: string;
  readonly claims: readonly AdmittedClaim[];
}

interface RememberedCommit {
  readonly manifestHash: string;
  readonly resources: Map<string, RememberedResource>;
  pending: number;
  eviction?: EvictionEntry;
}

interface EvictionEntry {
  readonly key: string;
  previous: EvictionEntry | undefined;
  next: EvictionEntry | undefined;
}

/**
 * In-flight commits cannot be evicted. A completed commit enters the replay window when its
 * last claim settles, and replaying it refreshes its position. Enrichment removes it until its
 * new claims settle. A linked order keeps both arbitrary removal and oldest eviction constant
 * time, even when a long run has left deleted slots in the lookup Map.
 */
const makeRememberedCommits = (maximum: number) => {
  const commits = new Map<string, RememberedCommit>();
  let oldest: EvictionEntry | undefined;
  let newest: EvictionEntry | undefined;

  const unlink = (commit: RememberedCommit) => {
    const entry = commit.eviction;
    if (!entry) return;
    if (entry.previous) entry.previous.next = entry.next;
    else oldest = entry.next;
    if (entry.next) entry.next.previous = entry.previous;
    else newest = entry.previous;
    delete commit.eviction;
  };

  const updateOrder = (key: string, commit: RememberedCommit) => {
    unlink(commit);
    if (commit.pending === 0) {
      const entry = { key, previous: newest, next: undefined };
      if (newest) newest.next = entry;
      else oldest = entry;
      newest = entry;
      commit.eviction = entry;
    }
    while (commits.size > maximum) {
      const first = oldest;
      if (!first) return;
      const evicted = commits.get(first.key)!;
      commits.delete(first.key);
      unlink(evicted);
    }
  };

  const clear = () => {
    commits.clear();
    oldest = undefined;
    newest = undefined;
  };
  return { commits, unlink, updateOrder, clear };
};

interface DeliveryTask {
  readonly claims: readonly AdmittedClaim[];
  readonly commitKey: string;
  readonly kind: LocalCommitLaneKind;
  readonly laneKey: string;
  readonly packet: CoreAuthorizedDeliveryPacket;
  readonly work: Effect.Effect<void, LocalCommitRuntimeError>;
}

interface QueuedDelivery {
  readonly laneToken: number;
  readonly task: DeliveryTask;
}

interface DeliveryLane {
  readonly pending: number;
  readonly queue: Queue.Queue<QueuedDelivery>;
  readonly token: number;
}

type DeliveryLanes = Readonly<Record<LocalCommitLaneKind, Map<string, DeliveryLane>>>;

interface LocalCommitState {
  readonly checkpoint: CoreStreamCheckpoint | null;
  readonly closed: boolean;
  readonly lanes: DeliveryLanes;
  readonly lastResetReason: LocalCommitStreamResetReason | null;
  readonly nextLaneToken: number;
  readonly nextResourceToken: number;
  readonly pendingDeliveries: number;
}

interface PlannedAdmission {
  readonly admission: LocalCommitAdmission;
  readonly completions: readonly Deferred.Deferred<void, LocalCommitRuntimeError>[];
  readonly nextResourceToken: number;
  readonly rememberedCommit: RememberedCommit;
  readonly claims: ReadonlyMap<string, AdmittedClaim>;
  readonly tasks: readonly DeliveryTask[];
}

interface AdmissionAnalysis {
  readonly existingCompletions: readonly Deferred.Deferred<void, LocalCommitRuntimeError>[];
  readonly identity: ReturnType<typeof identityOf>;
  readonly newClaims: readonly ResourceClaim[];
  readonly rememberedCommit: RememberedCommit | undefined;
}

const emptyLanes = (): DeliveryLanes => ({
  document: new Map(),
  projection: new Map(),
  notification: new Map(),
});

const initialState: Omit<LocalCommitState, "lanes"> = {
  checkpoint: null,
  closed: false,
  lastResetReason: null,
  nextLaneToken: 1,
  nextResourceToken: 1,
  pendingDeliveries: 0,
};

const runtimeError = (operation: string, cause: unknown): LocalCommitRuntimeError =>
  new LocalCommitRuntimeError({ operation, cause });

const validateDeliveryAddress = (scope: CoreAuthorizedDeliveryPacket["delivery_address"]): void => {
  if (!scope.library_id || scope.library_id.trim() !== scope.library_id) {
    throw new Error("Delivery address Library is invalid");
  }
  if (
    (scope.kind === "project" || scope.kind === "document") &&
    scope.project_id !== null &&
    scope.project_id !== undefined &&
    (!scope.project_id || scope.project_id.trim() !== scope.project_id)
  ) {
    throw new Error("Delivery address Project is invalid");
  }
  if (
    scope.kind === "document" &&
    (!scope.document_id || scope.document_id.trim() !== scope.document_id)
  ) {
    throw new Error("Delivery address Document is invalid");
  }
};

const deliveryAddressKey = (scope: CoreAuthorizedDeliveryPacket["delivery_address"]): string => {
  if (scope.kind === "library") return JSON.stringify(["library", scope.library_id]);
  if (scope.kind === "project") {
    return JSON.stringify(["project", scope.library_id, scope.project_id]);
  }
  return JSON.stringify([
    "document",
    scope.library_id,
    scope.project_id ?? null,
    scope.document_id,
  ]);
};

const scopedClaimKey = (
  scope: CoreAuthorizedDeliveryPacket["delivery_address"],
  claim: string,
): string => `${deliveryAddressKey(scope)}:${claim}`;

const sameValues = <Value>(actual: readonly Value[], expected: readonly Value[]): boolean =>
  actual.length === expected.length && actual.every((value, index) => value === expected[index]);

const validateCoverage = (packet: CoreAuthorizedDeliveryPacket): void => {
  const atomIds = packet.atoms.map((atom) => atom.descriptor.atom_id);
  const documentOrders = packet.document_effects.map((effect) => effect.reference.effect_order);
  const inlineDocumentOrders = packet.document_effects
    .filter((effect) => Boolean(effect.inline_update))
    .map((effect) => effect.reference.effect_order);
  const projectionScopeKeys = packet.projection_effects.map((effect) => effect.scope.canonical_key);
  if (
    !sameValues(packet.coverage.atom_ids, atomIds) ||
    !sameValues(packet.coverage.document_effect_orders, documentOrders) ||
    !sameValues(packet.coverage.inline_document_effect_orders, inlineDocumentOrders) ||
    !sameValues(packet.coverage.projection_scope_keys, projectionScopeKeys)
  ) {
    throw new Error("Authorized delivery packet coverage is inconsistent");
  }
  for (const effect of packet.projection_effects) {
    if (
      !effect.scope.canonical_key ||
      effect.scope.schema_version < 1 ||
      effect.base_revision < 0 ||
      effect.result_revision !== effect.base_revision + 1 ||
      effect.covered_commit_seq !== packet.manifest.identity.commit_seq ||
      !/^[a-f0-9]{64}$/u.test(effect.effect_hash)
    ) {
      throw new Error("Authorized Projection effect is invalid");
    }
  }
};

const identityOf = (packet: CoreAuthorizedDeliveryPacket) => {
  const identity = packet.manifest.identity;
  if (!Number.isSafeInteger(identity.commit_seq) || identity.commit_seq < 1) {
    throw new Error("Commit manifest sequence is invalid");
  }
  if (!identity.store_epoch || identity.store_epoch.trim() !== identity.store_epoch) {
    throw new Error("Commit manifest Store epoch is invalid");
  }
  if (!/^[a-f0-9]{64}$/u.test(identity.manifest_hash)) {
    throw new Error("Commit manifest hash is invalid");
  }
  if (!/^[a-f0-9]{64}$/u.test(packet.packet_hash)) {
    throw new Error("Authorized delivery packet hash is invalid");
  }
  if (
    !packet.manifest.operation_id ||
    packet.manifest.operation_id.trim() !== packet.manifest.operation_id ||
    !packet.manifest.committed_at
  ) {
    throw new Error("Authorized delivery packet manifest header is invalid");
  }
  validateDeliveryAddress(packet.delivery_address);
  validateDeliveryAddress(packet.delivery_address);
  validateCoverage(packet);
  return {
    key: `${identity.store_epoch}:${identity.commit_seq}`,
    storeEpoch: identity.store_epoch,
    manifestHash: identity.manifest_hash,
  };
};

const resourceClaims = (packet: CoreAuthorizedDeliveryPacket): readonly ResourceClaim[] => {
  const claims: ResourceClaim[] = [];
  for (const atom of packet.atoms) {
    const descriptor = atom.descriptor;
    claims.push({
      key: scopedClaimKey(packet.delivery_address, `notification:atom:${descriptor.atom_id}`),
      fingerprint: `${descriptor.kind}:${descriptor.payload_hash}`,
    });
    if (atom.payload.module === "owned_document") {
      claims.push({
        key: `document-control:atom:${descriptor.atom_id}:${atom.payload.event.document_id}`,
        fingerprint: `${descriptor.kind}:${descriptor.payload_hash}`,
      });
    }
  }
  for (const effect of packet.document_effects) {
    const reference = effect.reference;
    const coordinate = [
      reference.document_id,
      reference.generation,
      reference.base_head_seq,
      reference.result_head_seq,
      reference.effect_order,
    ].join(":");
    claims.push({
      key: `document:${coordinate}`,
      fingerprint: `${reference.update_id}:${reference.update_hash}:${reference.update_byte_length}`,
    });
    if (effect.inline_update) {
      claims.push({
        key: `document-inline:${coordinate}`,
        fingerprint: `${reference.update_hash}:${reference.update_byte_length}`,
      });
    }
  }
  for (const effect of packet.projection_effects) {
    claims.push({
      key: `projection:${effect.scope.canonical_key}:${effect.result_revision}`,
      fingerprint: effect.effect_hash,
    });
  }
  return claims;
};

const documentDeliveries = (
  packet: CoreAuthorizedDeliveryPacket,
  admittedByKey: ReadonlyMap<string, AdmittedClaim>,
): readonly DocumentDelivery[] => {
  const claimsByDocument = new Map<string, AdmittedClaim[]>();
  const add = (documentId: string, key: string): void => {
    const claim = admittedByKey.get(key);
    if (!claim) return;
    const claims = claimsByDocument.get(documentId) ?? [];
    claims.push(claim);
    claimsByDocument.set(documentId, claims);
  };
  for (const effect of packet.document_effects) {
    const reference = effect.reference;
    const coordinate = [
      reference.document_id,
      reference.generation,
      reference.base_head_seq,
      reference.result_head_seq,
      reference.effect_order,
    ].join(":");
    add(reference.document_id, `document:${coordinate}`);
    add(reference.document_id, `document-inline:${coordinate}`);
  }
  for (const atom of packet.atoms) {
    if (atom.payload.module !== "owned_document") continue;
    const documentId = atom.payload.event.document_id;
    add(documentId, `document-control:atom:${atom.descriptor.atom_id}:${documentId}`);
  }
  return [...claimsByDocument]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([documentId, claims]) => ({ documentId, claims }));
};

const analyzeAdmission = (
  remembered: ReadonlyMap<string, RememberedCommit>,
  packet: CoreAuthorizedDeliveryPacket,
  options: LocalCommitRuntimeOptions,
): AdmissionAnalysis => {
  const identity = identityOf(packet);
  if (identity.storeEpoch !== options.expectedStoreEpoch) {
    throw new Error(`Commit belongs to another Store epoch: ${identity.key}`);
  }
  if (packet.delivery_address.library_id !== options.expectedLibraryId) {
    throw new Error("Commit delivery belongs to another Library");
  }

  const rememberedCommit = remembered.get(identity.key);
  if (rememberedCommit && rememberedCommit.manifestHash !== identity.manifestHash) {
    throw new Error(`Commit manifest identity collision for ${identity.key}`);
  }
  const existingCompletions = new Set<Deferred.Deferred<void, LocalCommitRuntimeError>>();
  const newClaims = new Map<string, ResourceClaim>();
  for (const claim of resourceClaims(packet)) {
    const known = rememberedCommit?.resources.get(claim.key);
    const pending = newClaims.get(claim.key);
    if (
      (known && known.fingerprint !== claim.fingerprint) ||
      (pending && pending.fingerprint !== claim.fingerprint)
    ) {
      throw new Error(`Commit resource identity collision for ${identity.key}:${claim.key}`);
    }
    if (known) {
      existingCompletions.add(known.completion);
      continue;
    }
    newClaims.set(claim.key, claim);
  }

  return {
    existingCompletions: [...existingCompletions],
    identity,
    newClaims: [...newClaims.values()],
    rememberedCommit,
  };
};

const deliveryTasks = (
  packet: CoreAuthorizedDeliveryPacket,
  ingress: LocalCommitIngress,
  commitKey: string,
  admittedByKey: ReadonlyMap<string, AdmittedClaim>,
  options: LocalCommitRuntimeOptions,
): readonly DeliveryTask[] => {
  const tasks: DeliveryTask[] = [];
  for (const delivery of documentDeliveries(packet, admittedByKey)) {
    tasks.push({
      claims: delivery.claims,
      commitKey,
      kind: "document",
      laneKey: delivery.documentId,
      packet,
      work: options.onDocument(packet, delivery.documentId, ingress),
    });
  }
  for (const effect of packet.projection_effects) {
    const claim = admittedByKey.get(
      `projection:${effect.scope.canonical_key}:${effect.result_revision}`,
    );
    if (!claim) continue;
    tasks.push({
      claims: [claim],
      commitKey,
      kind: "projection",
      laneKey: effect.scope.canonical_key,
      packet,
      work: options.onProjection(packet, effect, ingress),
    });
  }
  for (const atom of packet.atoms) {
    const scopeKey = deliveryAddressKey(packet.delivery_address);
    const claim = admittedByKey.get(
      scopedClaimKey(packet.delivery_address, `notification:atom:${atom.descriptor.atom_id}`),
    );
    if (!claim) continue;
    tasks.push({
      claims: [claim],
      commitKey,
      kind: "notification",
      laneKey: JSON.stringify([scopeKey, commitKey]),
      packet,
      work: options.onNotification(packet, atom, ingress),
    });
  }
  return tasks;
};

const planAdmission = (
  remembered: ReadonlyMap<string, RememberedCommit>,
  resourceToken: number,
  packet: CoreAuthorizedDeliveryPacket,
  ingress: LocalCommitIngress,
  options: LocalCommitRuntimeOptions,
): Effect.Effect<PlannedAdmission, LocalCommitRuntimeError> =>
  Effect.gen(function* () {
    const analysis = yield* Effect.try({
      try: () => analyzeAdmission(remembered, packet, options),
      catch: (cause) => runtimeError("admit", cause),
    });
    const admittedByKey = new Map<string, AdmittedClaim>();
    const completions = new Set(analysis.existingCompletions);
    let nextResourceToken = resourceToken;
    for (const claim of analysis.newClaims) {
      const completion = yield* Deferred.make<void, LocalCommitRuntimeError>();
      const admitted = { ...claim, completion, token: nextResourceToken };
      nextResourceToken += 1;
      admittedByKey.set(claim.key, admitted);
      completions.add(completion);
    }

    const tasks = yield* Effect.try({
      try: () => deliveryTasks(packet, ingress, analysis.identity.key, admittedByKey, options),
      catch: (cause) => runtimeError("admit", cause),
    });

    return {
      admission: {
        kind:
          admittedByKey.size === 0
            ? "duplicate"
            : analysis.rememberedCommit
              ? "enriched"
              : "accepted",
        key: analysis.identity.key,
      },
      completions: [...completions],
      nextResourceToken,
      rememberedCommit: analysis.rememberedCommit ?? {
        manifestHash: analysis.identity.manifestHash,
        resources: new Map(),
        pending: 0,
      },
      claims: admittedByKey,
      tasks,
    };
  });

/**
 * Owns process-local LocalCommit deduplication, causal lane workers, retries,
 * and durable waiters in one Main Scope. Admission only schedules shared work;
 * interruption of any individual caller never cancels that physical delivery.
 */
export const make = (
  options: LocalCommitRuntimeOptions,
): Effect.Effect<LocalCommitRuntime["Service"], never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxRememberedCommits = Math.max(1, Math.floor(options.maxRememberedCommits ?? 100_000));
    const maxDeliveryAttempts = Math.max(1, Math.floor(options.maxDeliveryAttempts ?? 3));
    const maxPendingDeliveries = Math.max(1, Math.floor(options.maxPendingDeliveries ?? 10_000));
    const remembered = makeRememberedCommits(maxRememberedCommits);
    // Index and lane edits belong exclusively to the serialized transitions below.
    const state = yield* Ref.make<LocalCommitState>({ ...initialState, lanes: emptyLanes() });
    const transitions = yield* Semaphore.make(1);
    const workers = yield* FiberSet.make<void, never>();

    const settle = (
      delivery: QueuedDelivery,
      failure: LocalCommitRuntimeError | null,
      beforeCompletion: Effect.Effect<void> = Effect.void,
    ): Effect.Effect<boolean> =>
      transitions.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            if (current.closed) return true;
            const laneMap = current.lanes[delivery.task.kind];
            const lane = laneMap.get(delivery.task.laneKey);
            if (!lane || lane.token !== delivery.laneToken) return true;

            const key = delivery.task.commitKey;
            const commit = remembered.commits.get(key);
            const completions: Deferred.Deferred<void, LocalCommitRuntimeError>[] = [];
            if (commit) {
              for (const claim of delivery.task.claims) {
                const resource = commit.resources.get(claim.key);
                if (!resource || resource.status === "completed" || resource.token !== claim.token)
                  continue;
                completions.push(resource.completion);
                commit.pending -= 1;
                if (failure) commit.resources.delete(claim.key);
                else commit.resources.set(claim.key, { ...resource, status: "completed" });
              }
              if (commit.resources.size === 0) {
                remembered.unlink(commit);
                remembered.commits.delete(key);
              } else {
                remembered.updateOrder(key, commit);
              }
            }

            const pending = lane.pending - 1;
            if (pending === 0) laneMap.delete(delivery.task.laneKey);
            else laneMap.set(delivery.task.laneKey, { ...lane, pending });
            yield* Ref.set(state, {
              ...current,
              pendingDeliveries: current.pendingDeliveries - 1,
            });
            yield* beforeCompletion;
            for (const completion of completions) {
              yield* Deferred.done(completion, failure ? Exit.fail(failure) : Exit.void);
            }
            return pending === 0;
          }),
        ),
      );

    const notifyFailure = (failure: LocalCommitDeliveryError): Effect.Effect<void> => {
      if (!options.onError) return Effect.void;
      return Effect.exit(options.onError(failure)).pipe(Effect.asVoid);
    };

    const execute = (delivery: QueuedDelivery, attempt = 1): Effect.Effect<boolean> =>
      Effect.exit(delivery.task.work).pipe(
        Effect.flatMap((exit) => {
          if (Exit.isSuccess(exit)) return settle(delivery, null);
          if (Cause.hasInterruptsOnly(exit.cause)) return Effect.interrupt;
          if (attempt < maxDeliveryAttempts) return execute(delivery, attempt + 1);
          const cause = Cause.squash(exit.cause);
          const error = runtimeError(`deliver.${delivery.task.kind}`, cause);
          return settle(
            delivery,
            error,
            notifyFailure({
              lane: delivery.task.kind,
              laneKey: delivery.task.laneKey,
              packet: delivery.task.packet,
              error: cause,
            }),
          );
        }),
      );

    const runLane = (lane: DeliveryLane): Effect.Effect<void> => {
      const loop: Effect.Effect<void> = Queue.take(lane.queue).pipe(
        Effect.flatMap((delivery) =>
          execute(delivery).pipe(
            Effect.flatMap((empty) => {
              if (empty) return Queue.shutdown(lane.queue).pipe(Effect.asVoid);
              return Effect.suspend(() => loop);
            }),
          ),
        ),
      );
      return loop;
    };

    const admitInternal = (
      packet: CoreAuthorizedDeliveryPacket,
      ingress: LocalCommitIngress,
    ): Effect.Effect<PlannedAdmission, LocalCommitRuntimeError> =>
      transitions.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            if (current.closed) {
              return yield* runtimeError("admit", new Error("LocalCommit runtime is closed"));
            }
            const planned = yield* planAdmission(
              remembered.commits,
              current.nextResourceToken,
              packet,
              ingress,
              options,
            );
            if (current.pendingDeliveries + planned.tasks.length > maxPendingDeliveries) {
              return yield* runtimeError(
                "admit.capacity",
                new Error(`LocalCommit delivery capacity ${maxPendingDeliveries} is exhausted`),
              );
            }

            const lanes = current.lanes;
            const created: DeliveryLane[] = [];
            const scheduled: { readonly delivery: QueuedDelivery; readonly lane: DeliveryLane }[] =
              [];
            let nextLaneToken = current.nextLaneToken;
            for (const task of planned.tasks) {
              let lane = lanes[task.kind].get(task.laneKey);
              if (!lane) {
                // Global admission already fences total pending deliveries; the per-lane queue
                // uses the same hard bound so a future admission regression still fails closed.
                const queue = yield* Queue.bounded<QueuedDelivery>(maxPendingDeliveries);
                lane = { pending: 0, queue, token: nextLaneToken };
                nextLaneToken += 1;
                created.push(lane);
              }
              lane = { ...lane, pending: lane.pending + 1 };
              lanes[task.kind].set(task.laneKey, lane);
              scheduled.push({ delivery: { laneToken: lane.token, task }, lane });
            }

            const key = planned.admission.key;
            const commit = planned.rememberedCommit;
            for (const claim of planned.claims.values()) {
              commit.resources.set(claim.key, {
                completion: claim.completion,
                fingerprint: claim.fingerprint,
                status: "in_flight",
                token: claim.token,
              });
            }
            commit.pending += planned.claims.size;
            remembered.commits.set(key, commit);
            remembered.updateOrder(key, commit);
            yield* Ref.set(state, {
              ...current,
              nextLaneToken,
              nextResourceToken: planned.nextResourceToken,
              pendingDeliveries: current.pendingDeliveries + planned.tasks.length,
            });
            for (const item of scheduled) {
              if (!(yield* Queue.offer(item.lane.queue, item.delivery))) {
                return yield* Effect.die(new Error("Open LocalCommit lane rejected delivery"));
              }
            }
            for (const lane of created) {
              yield* FiberSet.run(workers, runLane(lane), { startImmediately: true });
            }
            return planned;
          }),
        ),
      );

    const admit = (
      packet: CoreAuthorizedDeliveryPacket,
      ingress: LocalCommitIngress,
    ): Effect.Effect<LocalCommitAdmission, LocalCommitRuntimeError> =>
      admitInternal(packet, ingress).pipe(Effect.map((planned) => planned.admission));

    const admitAndWait = (
      packet: CoreAuthorizedDeliveryPacket,
      ingress: "tailer",
    ): Effect.Effect<LocalCommitAdmission, LocalCommitRuntimeError> =>
      Effect.gen(function* () {
        const planned = yield* admitInternal(packet, ingress);
        yield* Effect.forEach(planned.completions, Deferred.await, { concurrency: "unbounded" });
        return planned.admission;
      });

    const observeCheckpoint = (
      checkpoint: CoreStreamCheckpoint,
    ): Effect.Effect<void, LocalCommitRuntimeError> =>
      transitions.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          if (current.closed) {
            return yield* runtimeError("checkpoint", new Error("LocalCommit runtime is closed"));
          }
          if (checkpoint.store_epoch !== options.expectedStoreEpoch) {
            return yield* runtimeError(
              "checkpoint",
              new Error("Stream checkpoint belongs to another Store epoch"),
            );
          }
          if (
            current.checkpoint &&
            checkpoint.generation === current.checkpoint.generation &&
            checkpoint.scanned_through_seq < current.checkpoint.scanned_through_seq
          ) {
            return yield* runtimeError(
              "checkpoint",
              new Error("Stream checkpoint moved backwards"),
            );
          }
          yield* Ref.set(state, { ...current, checkpoint });
        }),
      );

    const resetStream = (reason: LocalCommitStreamResetReason): Effect.Effect<void> =>
      transitions.withPermits(1)(
        Ref.update(state, (current) =>
          current.closed ? current : { ...current, checkpoint: null, lastResetReason: reason },
        ),
      );

    yield* Effect.addFinalizer(() =>
      transitions.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            if (current.closed) return;
            const closure = runtimeError("close", new Error("LocalCommit runtime closed"));
            const completions = [...remembered.commits.values()].flatMap((commit) =>
              commit.pending === 0
                ? []
                : [...commit.resources.values()]
                    .filter((resource) => resource.status === "in_flight")
                    .map((resource) => resource.completion),
            );
            remembered.clear();
            const queues = (Object.keys(current.lanes) as LocalCommitLaneKind[]).flatMap((kind) =>
              [...current.lanes[kind].values()].map((lane) => lane.queue),
            );
            yield* Ref.set(state, {
              ...current,
              closed: true,
              lanes: emptyLanes(),
              pendingDeliveries: 0,
            });
            for (const completion of completions) {
              yield* Deferred.done(completion, Exit.fail(closure));
            }
            yield* Effect.forEach(queues, Queue.shutdown, { discard: true });
          }),
        ),
      ),
    );

    return LocalCommitRuntime.of({
      admit,
      admitAndWait,
      diagnostics: Ref.get(state).pipe(
        Effect.map((current) => ({
          rememberedCommits: remembered.commits.size,
          activeLanes: {
            document: current.lanes.document.size,
            projection: current.lanes.projection.size,
            notification: current.lanes.notification.size,
          },
          pendingDeliveries: current.pendingDeliveries,
          checkpoint: current.checkpoint,
          lastResetReason: current.lastResetReason,
        })),
      ),
      observeCheckpoint,
      resetStream,
    });
  });
