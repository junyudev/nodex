import { getIntl } from "@/lib/i18n";
import { resolveBlockDocumentStructuralMutationParticipant } from "@/lib/block-document-mutation-registry";
import { useEffectEvent, useLayoutEffect, useMemo } from "react";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import {
  commitDatabaseViewOperations,
  isUnconfirmedDatabaseViewMutation,
  type DatabaseViewMutationReceipt,
} from "@/lib/database-view-row-mutations";
import {
  localDatabaseEdits,
  type LocalDatabaseEdit,
  type LocalDatabaseEditSubmission,
} from "@/lib/local-database-edits";
import { createUuidV7 } from "../../../shared/uuid-v7";
import type {
  InteractionHistory,
  InteractionHistoryBinding,
  HistoryReplayHandle,
  HistoryReplayResolution,
  HistoryCommandResolution,
} from "@/lib/surface-history/owner";
import { acquireContentInteractionHistory } from "@/lib/content-interaction-history";
import { contentRoutingContextKey } from "../../../shared/content-routing-context";
import type {
  SurfaceHistoryDirection,
  SurfaceHistorySnapshot,
} from "../../../shared/surface-history";
import {
  databaseViewHistoryAdapter,
  type DatabaseViewBlockDropCommand,
  type DatabaseViewHistoryIntent,
  type DatabaseViewHistoryReceipt,
  type DatabaseViewOperationsCommand,
} from "./database-view-history-adapter";

type ViewHistoryModel = Pick<
  DatabaseViewRenderModel,
  "libraryId" | "routingContext" | "storeEpoch" | "databaseViewId"
>;

/** Names a View together with the route it is shown through. */
export const databaseViewHistoryScopeKey = (model: ViewHistoryModel): string =>
  [
    model.libraryId,
    contentRoutingContextKey(model.routingContext),
    model.storeEpoch,
    model.databaseViewId,
  ].join("\0");

export interface DatabaseViewEditCommand extends Omit<
  DatabaseViewOperationsCommand,
  "operationId" | "commit"
> {
  /** Shows the edit before it waits its turn; by default every open surface shows it as is. */
  readonly present?: (edit: LocalDatabaseEdit) => void;
  readonly prepareOperations?: LocalDatabaseEditSubmission<unknown>["prepare"];
}

export interface DatabaseViewBlockDrop {
  readonly result: Extract<DatabaseViewHistoryReceipt, { readonly kind: "transfer" }>["result"];
  /** Takes back this drop, whether or not its View is still open, but nothing done after it. */
  undo(): Promise<HistoryReplayResolution>;
}

/** The View submits semantic actions; it never receives a cancellable history slot. */
export interface DatabaseViewMutationHistory {
  executeOperations(command: DatabaseViewEditCommand): Promise<DatabaseViewMutationReceipt | null>;
  executeBlockDrop(command: DatabaseViewBlockDropCommand): Promise<DatabaseViewBlockDrop | null>;
  request(direction: SurfaceHistoryDirection): HistoryReplayHandle;
  snapshot(): SurfaceHistorySnapshot;
  subscribe(listener: () => void): () => void;
  recover(): HistoryReplayHandle;
  /** Hears when an Undo or Redo has changed this View. */
  subscribeReplayCommitted(listener: () => void | Promise<void>): () => void;
  reset(): void;
}

/** History held an edit back, or nobody knows yet how it ended. The message is for the person. */
export class DatabaseViewHistoryCommandError extends Error {
  constructor(
    readonly status: "rejected" | "recovering" | "blocked",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DatabaseViewHistoryCommandError";
  }
}

const unconfirmed = (cause: unknown) =>
  new DatabaseViewHistoryCommandError(
    "recovering",
    getIntl().formatMessage({
      id: "database.databaseViewMutationHistory.confirmingLastEdit",
      defaultMessage: "Confirming your last edit. Earlier history is paused.",
    }),
    { cause },
  );

const receiptOf = (resolution: HistoryCommandResolution<DatabaseViewHistoryReceipt>) => {
  if (resolution.status === "committed") return resolution.receipt;
  if (resolution.status === "noop") return null;
  if (resolution.status === "recovering") throw unconfirmed(resolution.reason);
  throw new DatabaseViewHistoryCommandError(resolution.status, resolution.reason);
};

interface MountedView {
  readonly scopeKey: string;
  refresh(): Promise<unknown>;
}
interface DatabaseHistoryParticipant {
  readonly binding: InteractionHistoryBinding<
    DatabaseViewHistoryIntent,
    DatabaseViewHistoryReceipt,
    unknown
  >;
  readonly mountedViews: Set<MountedView>;
}
const participants = new WeakMap<InteractionHistory, DatabaseHistoryParticipant>();

/**
 * All Database Views of a timeline take part in it as one, for as long as it lasts. What was done
 * in a View can be undone after the View has left the screen, because Core needs no View for it.
 */
const databaseParticipant = (timeline: InteractionHistory): DatabaseHistoryParticipant => {
  const existing = participants.get(timeline);
  if (existing) return existing;
  const mountedViews = new Set<MountedView>();
  const participant = {
    mountedViews,
    binding: timeline.bind({
      adapter: (intent: DatabaseViewHistoryIntent) => ({
        ...databaseViewHistoryAdapter(intent),
        onCommitted: async (
          _receipt: DatabaseViewHistoryReceipt,
          direction: "forward" | SurfaceHistoryDirection,
        ) => {
          if (direction === "forward") return;
          const scopeKey = databaseViewHistoryScopeKey(intent.command.model);
          await Promise.all(
            [...mountedViews]
              .filter((view) => view.scopeKey === scopeKey)
              .map((view) => view.refresh()),
          );
        },
      }),
    }),
  };
  participants.set(timeline, participant);
  return participant;
};

const NOTHING_TO_REPLAY: HistoryReplayHandle = {
  accepted: false,
  entryId: null,
  result: Promise.resolve({ status: "noop" }),
};

/** Rendering creates a View's history; attaching it to a timeline belongs to the mounted View. */
export const createDatabaseViewMutationHistory = (scopeKey: string) => {
  let attached: DatabaseHistoryParticipant["binding"] | null = null;
  const listeners = new Set<() => void>();
  const replayListeners = new Set<() => void | Promise<void>>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  const empty: SurfaceHistorySnapshot = {
    ownerId: scopeKey,
    generation: 0,
    revision: 0,
    undo: { status: "empty", label: null, acceptsIntent: false, reason: null, recoveryActions: [] },
    redo: { status: "empty", label: null, acceptsIntent: false, reason: null, recoveryActions: [] },
  };
  const bindingFor = (model: ViewHistoryModel) => {
    if (!attached)
      throw new DatabaseViewHistoryCommandError(
        "rejected",
        getIntl().formatMessage({
          id: "database.databaseViewMutationHistory.viewDetached",
          defaultMessage: "This Database View is not attached.",
        }),
      );
    if (databaseViewHistoryScopeKey(model) === scopeKey) return attached;
    throw new DatabaseViewHistoryCommandError(
      "rejected",
      getIntl().formatMessage({
        id: "database.databaseViewMutationHistory.viewChanged",
        defaultMessage: "This Database View changed before the action started.",
      }),
    );
  };
  const history: DatabaseViewMutationHistory = {
    executeOperations: async ({ present, prepareOperations, ...command }) => {
      const { model, operations } = command;
      const binding = bindingFor(model);
      if (operations.length === 0) return null;
      const operationId = createUuidV7();
      const send = () =>
        commitDatabaseViewOperations({
          model,
          operations,
          operationId,
          prepare: prepareOperations,
          send: command.sendOperations,
        });
      let sending: ReturnType<typeof send> | null = null;
      const commit = () => (sending ??= send());
      let observed = false;
      (present ?? ((edit) => localDatabaseEdits.begin(edit)))({
        operationId,
        storeEpoch: model.storeEpoch,
        change: { kind: "write", operations, fields: [] },
      });
      const entry = binding.execute({
        kind: "data",
        command: {
          ...command,
          operationId,
          commit: () => {
            // History asks again only to confirm an edit whose reply was lost.
            if (observed) return send();
            observed = true;
            return commit();
          },
        },
      });
      if (!entry.accepted) {
        localDatabaseEdits.withdraw(operationId);
        receiptOf(await entry.result);
        return null;
      }
      void entry.result.then(({ status }) => {
        // Only an edit that history is still confirming will be asked about again.
        if (status !== "recovering") localDatabaseEdits.forsake(operationId);
      });
      // The edit takes its turn now, however long history is busy with earlier
      // ones. A person who leaves the View, or edits the same value on its Page
      // next, finds this edit saved and in the order they made it.
      try {
        return await commit();
      } catch (error) {
        if (!isUnconfirmedDatabaseViewMutation(error)) throw error;
        throw unconfirmed(error);
      }
    },
    executeBlockDrop: async (command) => {
      const binding = bindingFor(command.model);
      const handle = binding.execute({ kind: "block_drop", command });
      const { entryId } = handle;
      if (handle.accepted) {
        command.onAdmitted?.(handle);
        if (!command.altKey)
          resolveBlockDocumentStructuralMutationParticipant(
            command.session.payload.sourceSurfaceId,
          )?.presentRemoval?.({
            operationId: command.operationId,
            gestureIdentity: command.session.sessionId,
            rootBlockIds: command.session.payload.rootBlockIds,
            action: "move",
            observe: (listener) =>
              handle.observe((state) => {
                if (state.status !== "committed") return listener(state);
                if (state.receipt.kind !== "transfer") return listener({ status: "noop" });
                listener({ ...state, receipt: state.receipt.result.value });
              }),
          });
      }
      const receipt = receiptOf(await handle.result);
      if (receipt?.kind !== "transfer" || entryId === null) return null;
      return {
        result: receipt.result,
        undo: () => binding.request("undo", entryId).result,
      };
    },
    request: (direction) => attached?.request(direction) ?? NOTHING_TO_REPLAY,
    recover: () => attached?.recover() ?? NOTHING_TO_REPLAY,
    snapshot: () => attached?.snapshot() ?? empty,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeReplayCommitted: (listener) => {
      replayListeners.add(listener);
      return () => {
        replayListeners.delete(listener);
      };
    },
    reset: () => attached?.reset(),
  };
  return {
    history,
    /** Ends with the mounted View; what was done in it stays in the timeline. */
    attach: (timeline: InteractionHistory): (() => void) => {
      const { binding, mountedViews } = databaseParticipant(timeline);
      const view: MountedView = {
        scopeKey,
        refresh: () => Promise.all([...replayListeners].map((listener) => listener())),
      };
      const unsubscribe = timeline.subscribe(publish);
      mountedViews.add(view);
      attached = binding;
      publish();
      return () => {
        unsubscribe();
        mountedViews.delete(view);
        attached = null;
      };
    },
  };
};

export const useDatabaseViewMutationHistory = (
  model: ViewHistoryModel | null | undefined,
  provided?: DatabaseViewMutationHistory,
): DatabaseViewMutationHistory => {
  const scopeKey = model ? databaseViewHistoryScopeKey(model) : "pending";
  const mounted = useMemo(
    () => (provided ? null : createDatabaseViewMutationHistory(scopeKey)),
    [provided, scopeKey],
  );
  const readModel = useEffectEvent(() => model);
  useLayoutEffect(() => {
    const model = readModel();
    if (!mounted || !model) return;
    const lease = acquireContentInteractionHistory(model);
    const detach = mounted.attach(lease.history);
    return () => {
      detach();
      lease.release();
    };
  }, [mounted]);
  return provided ?? mounted!.history;
};
