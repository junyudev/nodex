import { defineMessages, getIntl } from "@/lib/i18n";
import { createUuidV7 } from "../../../shared/uuid-v7";
import type {
  SurfaceHistoryCapability,
  SurfaceHistoryDirection,
  SurfaceHistorySnapshot,
} from "../../../shared/surface-history";
import type { ContentEditLocation } from "../content-edit-issues";

/** What a person reads when an edit, an Undo or a Redo could not happen. */
const messages = defineMessages({
  confirming: {
    id: "lib.surfaceHistory.confirming",
    defaultMessage: "Your last edit is still being confirmed. Try again in a moment.",
  },
  busy: {
    id: "lib.surfaceHistory.busy",
    defaultMessage: "Too many edits are waiting to be saved. Try again in a moment.",
  },
  tooLarge: {
    id: "lib.surfaceHistory.tooLarge",
    defaultMessage: "This edit is too large to save while others are waiting.",
  },
  closed: {
    id: "lib.surfaceHistory.closed",
    defaultMessage: "This content is no longer open.",
  },
  cleared: {
    id: "lib.surfaceHistory.cleared",
    defaultMessage: "Undo history was cleared before this could start.",
  },
  unconfirmed: {
    id: "lib.surfaceHistory.unconfirmed",
    defaultMessage: "The edit could not be confirmed.",
  },
  closedUnconfirmed: {
    id: "lib.surfaceHistory.closedUnconfirmed",
    defaultMessage: "Its Page was closed before it was confirmed.",
  },
});
const say = (message: keyof typeof messages): string => getIntl().formatMessage(messages[message]);
const irreversibleReason = (
  label: string,
  direction: SurfaceHistoryDirection,
  tooLarge = false,
): string =>
  tooLarge
    ? getIntl().formatMessage(
        {
          id: "lib.surfaceHistory.tooLargeToReplay",
          defaultMessage:
            "{direction, select, undo {“{label}” is too large to undo.} other {“{label}” is too large to redo.}}",
        },
        { direction, label },
      )
    : getIntl().formatMessage(
        {
          id: "lib.surfaceHistory.irreversible",
          defaultMessage:
            "{direction, select, undo {“{label}” can’t be undone.} other {“{label}” can’t be redone.}}",
        },
        { direction, label },
      );
const neverConfirmedReason = (
  label: string,
  direction: HistoryAttentionTarget["direction"],
): string =>
  getIntl().formatMessage(
    {
      id: "lib.surfaceHistory.neverConfirmed",
      defaultMessage:
        "{direction, select, redo {“{label}” was never confirmed, so it can’t be redone.} other {“{label}” was never confirmed, so it can’t be undone.}}",
    },
    { direction, label },
  );

export interface HistoryAttentionTarget {
  readonly generation: number;
  readonly entryId: number;
  readonly direction: "forward" | SurfaceHistoryDirection;
}

interface HistoryFailure {
  readonly kind: "unconfirmed" | "replay-failed";
  readonly direction: HistoryAttentionTarget["direction"];
  readonly reason: string;
}

/** Recovery observes the exact failed action, independently of native Undo availability. */
export interface HistoryAttention extends HistoryAttentionTarget, HistoryFailure {
  readonly ownerId: string;
  readonly revision: number;
  readonly label: string;
  readonly location: ContentEditLocation | null;
  readonly checking: boolean;
  readonly canRetry: boolean;
  readonly canReset: boolean;
}

/** What nothing else tells the person about something they did. */
export type HistoryNotice =
  /** An Undo or Redo changed content that is not on screen. */
  | {
      readonly kind: "replayed";
      readonly direction: SurfaceHistoryDirection;
      readonly label: string;
      readonly location: ContentEditLocation | null;
    }
  /** An outcome that was open at first: it did not happen after all, or nobody can find out. */
  | {
      readonly kind: "refused" | "unconfirmed";
      readonly direction: HistoryAttentionTarget["direction"];
      readonly label: string;
      readonly reason: string;
    };

export type HistoryCommandOutcome<Receipt> =
  | { readonly kind: "committed"; readonly receipt: Receipt }
  /** Refused for good: it has not happened, and asking again would change nothing. */
  | { readonly kind: "rejected"; readonly reason: string }
  /** It may have happened, or may still: the same request can be sent again. */
  | { readonly kind: "unknown"; readonly reason: string }
  /** Whether it happened can no longer be found out. */
  | { readonly kind: "unrecoverable"; readonly reason: string };

export type HistoryReceiptInterpretation<Inverse> =
  | { readonly kind: "reversible"; readonly inverse: Inverse }
  | { readonly kind: "noop" }
  /** The action stands: no complete inverse can take it back. */
  | { readonly kind: "irreversible" };

export type HistoryPreparation<Request, Receipt> =
  | { readonly kind: "submit"; readonly request: Request }
  | { readonly kind: "complete"; readonly receipt: Receipt };

export type HistoryCommandResolution<Receipt> =
  | { readonly status: "committed"; readonly receipt: Receipt; readonly entryId: number }
  | { readonly status: "noop" }
  | { readonly status: "rejected" | "recovering" | "blocked"; readonly reason: string };

export type HistoryCommandObservation<Receipt> =
  | HistoryCommandResolution<Receipt>
  | { readonly status: "admitted" | "preparing" | "submitted" | "revoked" };

const isTerminal = ({ status }: HistoryCommandObservation<unknown>): boolean =>
  !["admitted", "preparing", "submitted", "recovering"].includes(status);

/** A subscription belongs to the admitted action, including exact-attempt recovery. */
const commandObservation = <Receipt>(initial: HistoryCommandObservation<Receipt>) => {
  let current = initial;
  const listeners = new Set<(state: HistoryCommandObservation<Receipt>) => void>();
  const terminal = () => isTerminal(current);
  const notify = (listener: (state: HistoryCommandObservation<Receipt>) => void) => {
    try {
      listener(current);
    } catch {
      /* Presentation cannot alter durable history. */
    }
  };
  return {
    observe: (listener: (state: HistoryCommandObservation<Receipt>) => void) => {
      if (!terminal()) listeners.add(listener);
      notify(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (state: HistoryCommandObservation<Receipt>) => {
      if (terminal()) return;
      current = state;
      for (const listener of listeners) notify(listener);
      if (terminal()) listeners.clear();
    },
  };
};

/** A caller may observe an admitted action, but cannot erase a sent action. */
export interface HistoryCommandHandle<Receipt> {
  readonly accepted: boolean;
  readonly entryId: number | null;
  readonly result: Promise<HistoryCommandResolution<Receipt>>;
  readonly observe: (listener: (state: HistoryCommandObservation<Receipt>) => void) => () => void;
}

/** How an action ended, also when its first answer had left that open. */
export const finalOutcome = async <Receipt>(
  handle: HistoryCommandHandle<Receipt>,
): Promise<HistoryCommandObservation<Receipt>["status"]> => {
  const answer = await handle.result;
  if (isTerminal(answer)) return answer.status;
  return new Promise((resolve) => {
    handle.observe((state) => {
      if (isTerminal(state)) resolve(state.status);
    });
  });
};

export interface HistoryContentAdapter<Intent, Request, Receipt, Inverse> {
  describe(intent: Intent): string;
  /** Captured with the admitted gesture; navigation cannot retarget a later recovery. */
  locate?(): ContentEditLocation | null;
  /**
   * The Documents an action was made in. When what was typed in one of them is lost with its
   * editor, whatever was done there before ends too: it could only be reached through that typing.
   */
  documents?(inverse: Inverse | undefined): readonly string[];
  /** Whether the person can see now what replaying this inverse changes. */
  presented?(inverse: Inverse | undefined): boolean;
  prepare(intent: Intent): Promise<HistoryPreparation<Request, Receipt>>;
  prepareInverse(inverse: Inverse): Promise<HistoryPreparation<Request, Receipt>>;
  submit(request: Request): Promise<HistoryCommandOutcome<Receipt>>;
  interpret(receipt: Receipt): HistoryReceiptInterpretation<Inverse>;
  /** Opaque native captures need content-owned accounting, not JSON serialization. */
  inverseBytes?(inverse: Inverse): number;
  exceedsReplayBounds?(inverse: Inverse): boolean;
  checkInverse?(
    inverse: Inverse,
  ): Promise<{ readonly state: "ready" | "superseded" | "unavailable" }>;
  replayLocal?(
    inverse: Inverse,
    direction: SurfaceHistoryDirection,
  ): { readonly kind: "committed"; readonly receipt: Receipt } | { readonly kind: "defer" };
  release?(inverse: Inverse, reason: "consumed" | "discarded"): void | Promise<void>;
  /** Retire receipt resources that cannot become a complete retained inverse. */
  discardReceipt?(receipt: Receipt): void | Promise<void>;
  abandon?(request: Request, inverse?: Inverse): Promise<void>;
  onCommitted?(
    receipt: Receipt,
    direction: HistoryAttentionTarget["direction"],
  ): void | Promise<void>;
  onError?(error: unknown): void;
  /** A detached participant may recover sent requests, but cannot prepare new ones. */
  available?(): boolean;
}

export interface HistoryRetainedEntry<Inverse> {
  readonly entryId: number;
  readonly direction: SurfaceHistoryDirection;
  readonly state: EntryState<Inverse>["kind"];
  readonly inverse: Inverse | undefined;
}

export interface SurfaceHistory<Intent, Receipt, Inverse = unknown> {
  execute(intent: Intent): HistoryCommandHandle<Receipt>;
  /** Records a synchronous local transaction that already committed. Unlike a
   * durable command, local capture must remain available during recovery.
   */
  capture(intent: Intent, receipt: Receipt): HistoryCommandResolution<Receipt>;
  /** Refreshes a still-reachable native capture group without replacing its identity. */
  refreshCapture(entryId: number): boolean;
  retained(): readonly HistoryRetainedEntry<Inverse>[];
  reconcile(input: {
    readonly entryId: number;
    readonly expectedInverse: Inverse;
    readonly state: "superseded" | "unavailable";
  }): boolean;
  request(
    direction: SurfaceHistoryDirection,
    targetEntryId?: number,
  ): HistoryCommandHandle<Receipt>;
  recover(target?: HistoryAttentionTarget): HistoryCommandHandle<Receipt>;
  snapshot(): SurfaceHistorySnapshot;
  attention(): readonly HistoryAttention[];
  subscribe(listener: () => void): () => void;
  reset(): void;
  close(): void;
  whenIdle(): Promise<void>;
}

/** How many Blocks a window's history refers to at most, and one action in it. */
export const MAX_RETAINED_HISTORY_IDENTITIES = 10_000;

interface Limits {
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly maxPending: number;
  readonly maxRequestBytes: number;
  readonly maxRetainedIdentities: number;
}
type EntryState<Inverse> =
  | {
      readonly kind: "pending";
      readonly phase: "preparing" | "submitting" | "recovering";
      readonly inverse?: Inverse;
      readonly failure?: HistoryFailure;
    }
  | { readonly kind: "ready"; readonly inverse: Inverse }
  /** Committed for good. */
  | { readonly kind: "irreversible"; readonly inverse?: Inverse; readonly tooLarge?: boolean }
  /** Nobody could confirm its outcome, or its Undo or Redo could not even be prepared. */
  | {
      readonly kind: "blocked";
      readonly reason: string;
      readonly inverse?: Inverse;
      readonly failure: HistoryFailure;
    };
interface Entry<Inverse, Adapter> {
  readonly id: number;
  readonly local: boolean;
  readonly label: string;
  readonly location: ContentEditLocation | null;
  state: EntryState<Inverse>;
  bytes: number;
  readonly adapter: Adapter;
  /** Its action may still settle, but nothing is kept to reverse it. */
  retired?: boolean;
}
interface Attempt<Request, Inverse, Adapter> {
  readonly entry: Entry<Inverse, Adapter>;
  readonly direction: "forward" | SurfaceHistoryDirection;
  readonly request: Request;
  readonly bytes: number;
  readonly branch: number;
  readonly originalInverse?: Inverse;
  abandoned?: boolean;
}
interface Job<Receipt> {
  readonly direction: "forward" | SurfaceHistoryDirection;
  readonly run: () => Promise<HistoryCommandResolution<Receipt>>;
  readonly complete: (resolution: HistoryCommandResolution<Receipt>) => void;
}
interface HistoryScope<Request, Inverse, Receipt, Adapter> {
  readonly generation: number;
  readonly undo: Entry<Inverse, Adapter>[];
  readonly redo: Entry<Inverse, Adapter>[];
  readonly queue: Job<Receipt>[];
  readonly attempts: Map<number, Attempt<Request, Inverse, Adapter>>;
  active: "forward" | SurfaceHistoryDirection | null;
  activeReplay: Pick<Attempt<Request, Inverse, Adapter>, "entry" | "direction" | "branch"> | null;
  uncertain: Attempt<Request, Inverse, Adapter> | null;
  branch: number;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : say("unconfirmed");
const failureOf = (state: EntryState<unknown>): HistoryFailure | undefined =>
  state.kind === "pending" || state.kind === "blocked" ? state.failure : undefined;
/** What could not be prepared may be another time. An outcome nobody confirmed stays unknown. */
const canTryAgain = (state: EntryState<unknown>): boolean =>
  state.kind === "blocked" && state.failure.kind === "replay-failed";
const byteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;
const emptyCapability: SurfaceHistoryCapability = Object.freeze({
  status: "empty",
  label: null,
  acceptsIntent: false,
  reason: null,
  recoveryActions: [],
});

/** Owns admission, command order, exact attempts and the reachable history interval.
 * Content adapters alone prepare requests and interpret authoritative inverses.
 */
const createHistoryEngine = <Intent, Request, Receipt, Inverse>(options: {
  readonly adapter:
    | HistoryContentAdapter<Intent, Request, Receipt, Inverse>
    | ((intent: Intent) => HistoryContentAdapter<Intent, Request, Receipt, Inverse>);
  readonly limits?: Partial<Limits>;
  readonly retainedIdentityCount?: () => number;
  readonly initialCaptures?: Partial<
    Record<
      SurfaceHistoryDirection,
      readonly { readonly intent: Intent; readonly receipt: Receipt }[]
    >
  >;
  readonly onError?: (error: unknown) => void;
  readonly onNotice?: (notice: HistoryNotice) => void;
}): SurfaceHistory<Intent, Receipt, Inverse> & {
  retainedFor(
    matches: (adapter: HistoryContentAdapter<Intent, Request, Receipt, Inverse>) => boolean,
  ): readonly HistoryRetainedEntry<Inverse>[];
  retire(
    matches: (adapter: HistoryContentAdapter<Intent, Request, Receipt, Inverse>) => boolean,
  ): void;
  adopt(
    captures: Partial<
      Record<
        SurfaceHistoryDirection,
        readonly { readonly intent: Intent; readonly receipt: Receipt }[]
      >
    >,
  ): void;
} => {
  type Adapter = HistoryContentAdapter<Intent, Request, Receipt, Inverse>;
  type Slot = Entry<Inverse, Adapter>;
  type FrozenAttempt = Attempt<Request, Inverse, Adapter>;
  const limits: Limits = {
    maxEntries: 50,
    maxBytes: 16 * 1024 * 1024,
    maxPending: 100,
    maxRequestBytes: 32 * 1024 * 1024,
    maxRetainedIdentities: MAX_RETAINED_HISTORY_IDENTITIES,
    ...options.limits,
  };
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value < 1))
    throw new Error("History limits must be positive safe integers.");
  const ownerId = createUuidV7();
  const makeScope = (generation: number): HistoryScope<Request, Inverse, Receipt, Adapter> => ({
    generation,
    undo: [],
    redo: [],
    queue: [],
    attempts: new Map(),
    active: null,
    activeReplay: null,
    uncertain: null,
    branch: 0,
  });
  let scope = makeScope(1);
  let sequence = 0;
  let historicalSequence = 0;
  let revision = 0;
  let activeCount = 0;
  let requestBytes = 0;
  let closed = false;
  let replayingLocal = false;
  const listeners = new Set<() => void>();
  const releases = new Set<Promise<void>>();
  const observations = new Map<number, ReturnType<typeof commandObservation<Receipt>>>();
  const observeEntry = (entryId: number | null, state: HistoryCommandObservation<Receipt>) => {
    if (entryId === null) return;
    observations.get(entryId)?.update(state);
    if (!["admitted", "preparing", "submitted", "recovering"].includes(state.status))
      observations.delete(entryId);
  };
  const idleWaiters = new Set<() => void>();
  const isIdle = () =>
    releases.size === 0 &&
    (closed || (!scope.active && (scope.uncertain !== null || scope.queue.length === 0)));
  const settleIdle = () => {
    if (!isIdle()) return;
    for (const complete of idleWaiters) complete();
    idleWaiters.clear();
  };
  const report = (error: unknown, adapter?: Adapter) =>
    (adapter?.onError ?? options.onError)?.(error);
  const retainRelease = (release: void | Promise<void>, adapter?: Adapter) => {
    if (!release) return;
    const pending = release.catch((error: unknown) => report(error, adapter));
    releases.add(pending);
    void pending.finally(() => {
      releases.delete(pending);
      settleIdle();
    });
  };
  const releaseInverse = (adapter: Adapter, inverse: Inverse, reason: "consumed" | "discarded") => {
    try {
      retainRelease(adapter.release?.(inverse, reason), adapter);
    } catch (error) {
      report(error, adapter);
    }
  };
  // The opposite gesture can be admitted before a replay receipt moves its
  // entry. Keep its exact frontier and branch; never predict the actual inverse.
  const pendingOppositeEntry = (direction: SurfaceHistoryDirection): Slot | undefined => {
    const replay = scope.activeReplay ?? scope.uncertain;
    const opposite = direction === "undo" ? "redo" : "undo";
    if (
      replay?.direction !== opposite ||
      replay.branch !== scope.branch ||
      replay.entry.retired ||
      !scope[opposite].includes(replay.entry)
    )
      return;
    return replay.entry;
  };
  // What ends with a participant's actions: beyond the first of them, whatever was done in the
  // same Documents, which could only be reached through it. Anything done elsewhere stays, whatever
  // lay between.
  const endingWith = (
    matches: (entry: Slot) => boolean,
    direction: SurfaceHistoryDirection,
  ): readonly Slot[] => {
    const documents = new Set<string>();
    const lost: Slot[] = [];
    const frontier = pendingOppositeEntry(direction);
    for (const entry of [...(frontier ? [frontier] : []), ...scope[direction].toReversed()]) {
      const made = entry.adapter.documents?.(entry.state.inverse) ?? [];
      if (!matches(entry) && !made.some((documentId) => documents.has(documentId))) continue;
      for (const documentId of made) documents.add(documentId);
      lost.push(entry);
    }
    return lost;
  };
  const capability = (direction: SurfaceHistoryDirection): SurfaceHistoryCapability => {
    if (closed) return emptyCapability;
    const pendingOpposite = pendingOppositeEntry(direction);
    const entry = pendingOpposite ?? scope[direction].at(-1);
    if (!entry) return emptyCapability;
    if (scope.uncertain || pendingOpposite || entry.state.kind === "pending")
      return {
        status: "waiting",
        label: entry.label,
        acceptsIntent: !scope.uncertain,
        reason: say("confirming"),
        recoveryActions: scope.uncertain ? ["retry", "reset"] : [],
      };
    // Asking for what cannot be done is how the person hears why, and gets past it.
    if (entry.state.kind === "irreversible")
      return {
        status: "blocked",
        label: entry.label,
        acceptsIntent: true,
        reason: irreversibleReason(entry.label, direction, entry.state.tooLarge),
        recoveryActions: [],
      };
    if (entry.state.kind === "blocked")
      return {
        status: "blocked",
        label: entry.label,
        acceptsIntent: true,
        reason: entry.state.reason,
        recoveryActions: canTryAgain(entry.state) ? ["retry", "reset"] : ["reset"],
      };
    return {
      status: "ready",
      label: entry.label,
      acceptsIntent: true,
      reason: null,
      recoveryActions: [],
    };
  };
  const readSnapshot = (): SurfaceHistorySnapshot => ({
    ownerId,
    generation: scope.generation,
    revision,
    undo: capability("undo"),
    redo: capability("redo"),
  });
  const readAttention = (): readonly HistoryAttention[] => {
    if (closed) return [];
    const candidates = [
      scope.uncertain?.entry,
      scope.activeReplay?.entry,
      scope.undo.at(-1),
      scope.redo.at(-1),
    ];
    return [...new Set(candidates)].flatMap((entry): HistoryAttention[] => {
      const failure = entry && failureOf(entry.state);
      if (!failure) return [];
      const checking = entry.state.kind === "pending" && entry.state.phase !== "recovering";
      return [
        {
          ...failure,
          ownerId,
          generation: scope.generation,
          revision,
          entryId: entry.id,
          label: entry.label,
          location: entry.location,
          checking,
          canRetry:
            !scope.active &&
            (scope.uncertain ? scope.uncertain.entry === entry : canTryAgain(entry.state)),
          canReset: !scope.active,
        },
      ];
    });
  };
  let snapshot = readSnapshot();
  let attention = readAttention();
  const publish = () => {
    revision++;
    snapshot = readSnapshot();
    attention = readAttention();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        report(error);
      }
    }
    settleIdle();
  };
  const remove = (entries: Slot[], entry: Slot) => {
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
  };
  const retains = (owner: typeof scope, entry: Slot) =>
    owner.undo.includes(entry) || owner.redo.includes(entry);
  const discard = (owner: typeof scope, entry: Slot) => {
    const { adapter } = entry;
    const attempt = owner.attempts.get(entry.id);
    if (attempt) {
      if (!attempt.abandoned && adapter.abandon) {
        attempt.abandoned = true;
        try {
          retainRelease(adapter.abandon(attempt.request, attempt.originalInverse), adapter);
        } catch (error) {
          report(error, adapter);
        }
      }
      return;
    }
    if (entry.state.kind !== "pending" && entry.state.inverse !== undefined)
      releaseInverse(adapter, entry.state.inverse, "discarded");
  };
  /**
   * Gives up an Undo or Redo that cannot be done, as whoever asked for it is being told. The next
   * one goes on with what was done before; stopping here would end both for the whole window.
   */
  const pass = (owner: typeof scope, entry: Slot, direction: SurfaceHistoryDirection) => {
    remove(owner[direction], entry);
    discard(owner, entry);
    publish();
  };
  const fork = (owner: typeof scope, throughEntryId: number) => {
    owner.branch++;
    for (const entry of [...owner.redo]) {
      if (entry.id >= throughEntryId) continue;
      remove(owner.redo, entry);
      discard(owner, entry);
    }
  };
  const trim = (owner: typeof scope) => {
    let count = owner.undo.length + owner.redo.length;
    let bytes = [...owner.undo, ...owner.redo].reduce((sum, entry) => sum + entry.bytes, 0);
    while (
      count > limits.maxEntries ||
      bytes > limits.maxBytes ||
      (options.retainedIdentityCount?.() ?? 0) > limits.maxRetainedIdentities
    ) {
      const entries = owner.undo.length > 0 ? owner.undo : owner.redo;
      const entry = entries.shift();
      if (!entry) return;
      bytes -= entry.bytes;
      count--;
      discard(owner, entry);
    }
  };
  /** An inverse too large to keep or to replay is no inverse: its action stands. */
  const weigh = (entry: Slot) => {
    const { adapter, state } = entry;
    if (state.kind === "ready") {
      let tooLarge = false;
      try {
        const bytes = adapter.inverseBytes?.(state.inverse) ?? byteLength(state);
        if (!Number.isSafeInteger(bytes) || bytes < 0)
          throw new Error("History size must be a non-negative safe integer.");
        entry.bytes = bytes;
        tooLarge = bytes > limits.maxBytes || adapter.exceedsReplayBounds?.(state.inverse) === true;
        if (!tooLarge) return;
      } catch (error) {
        report(error, adapter);
      }
      releaseInverse(adapter, state.inverse, "discarded");
      entry.state = { kind: "irreversible", tooLarge };
    }
    entry.bytes = byteLength(entry.state);
  };
  const drain = (owner: typeof scope) => {
    if (owner.active || owner.uncertain || owner !== scope || closed) return;
    const job = owner.queue.shift();
    if (!job) return;
    owner.active = job.direction;
    activeCount++;
    const finish = (resolution: HistoryCommandResolution<Receipt>) => {
      owner.active = null;
      owner.activeReplay = null;
      activeCount--;
      if (owner === scope) publish();
      job.complete(resolution);
      drain(owner);
    };
    void job.run().then(finish, (error: unknown) => {
      report(error);
      finish({ status: "blocked", reason: reasonOf(error) });
    });
  };
  const immediate = (
    status: "noop" | "rejected" | "blocked",
    reason = "",
  ): HistoryCommandHandle<Receipt> => ({
    accepted: false,
    entryId: null,
    result: Promise.resolve(status === "noop" ? { status } : { status, reason }),
    observe: commandObservation<Receipt>(status === "noop" ? { status } : { status, reason })
      .observe,
  });
  const unavailable = (): string | null => {
    if (closed) return say("closed");
    if (replayingLocal || scope.uncertain) return say("confirming");
    if (activeCount + scope.queue.length >= limits.maxPending || releases.size >= limits.maxPending)
      return say("busy");
    return null;
  };
  const enqueue = (
    owner: typeof scope,
    entryId: number | null,
    direction: "forward" | SurfaceHistoryDirection,
    run: () => Promise<HistoryCommandResolution<Receipt>>,
  ): HistoryCommandHandle<Receipt> => {
    // An action keeps its observation through its own recovery. An Undo or Redo of it is another
    // command, whose end says nothing about the action itself.
    const forward = direction === "forward" && entryId !== null;
    const observation =
      (forward ? observations.get(entryId) : undefined) ??
      commandObservation<Receipt>({ status: "admitted" });
    if (forward) observations.set(entryId, observation);
    let complete!: (resolution: HistoryCommandResolution<Receipt>) => void;
    const result = new Promise<HistoryCommandResolution<Receipt>>((resolve) => {
      complete = (resolution) => {
        if (forward) observeEntry(entryId, resolution);
        else observation.update(resolution);
        resolve(resolution);
      };
    });
    owner.queue.push({ direction, run, complete });
    drain(owner);
    return { accepted: true, entryId, result, observe: observation.observe };
  };
  const finishAttempt = (owner: typeof scope, attempt: FrozenAttempt) => {
    if (!owner.attempts.delete(attempt.entry.id)) return;
    if (owner.uncertain === attempt) owner.uncertain = null;
    requestBytes -= attempt.bytes;
  };
  const interpret = (adapter: Adapter, receipt: Receipt): HistoryReceiptInterpretation<Inverse> => {
    let interpretation: HistoryReceiptInterpretation<Inverse>;
    try {
      interpretation = adapter.interpret(receipt);
    } catch (error) {
      report(error, adapter);
      interpretation = { kind: "irreversible" };
    }
    if (interpretation.kind !== "reversible") {
      try {
        retainRelease(adapter.discardReceipt?.(receipt), adapter);
      } catch (error) {
        report(error, adapter);
      }
    }
    return interpretation;
  };
  const installReceipt = (
    owner: typeof scope,
    attempt: Pick<FrozenAttempt, "entry" | "direction" | "branch" | "originalInverse">,
    receipt: Receipt,
  ): HistoryCommandResolution<Receipt> => {
    const { entry, direction } = attempt;
    const { adapter } = entry;
    const source = direction === "redo" ? owner.redo : owner.undo;
    const target =
      direction === "forward" ? owner.undo : direction === "undo" ? owner.redo : owner.undo;
    const reachable = owner === scope && !closed && source.includes(entry);
    const interpretation = interpret(adapter, receipt);
    if (reachable) {
      try {
        retainRelease(adapter.onCommitted?.(receipt, direction), adapter);
      } catch (error) {
        report(error, adapter);
      }
    }
    if (attempt.originalInverse !== undefined)
      releaseInverse(adapter, attempt.originalInverse, "consumed");
    if (direction !== "forward" || interpretation.kind === "noop") remove(source, entry);
    if (interpretation.kind === "noop") {
      if (owner === scope) publish();
      return { status: "noop" };
    }
    if (direction === "forward") fork(owner, entry.id);
    else if (reachable && adapter.presented?.(attempt.originalInverse) === false)
      options.onNotice?.({
        kind: "replayed",
        direction,
        label: entry.label,
        location: adapter.locate?.() ?? entry.location,
      });
    if (
      !reachable ||
      entry.retired ||
      (direction !== "forward" && owner.branch !== attempt.branch)
    ) {
      remove(source, entry);
      if (interpretation.kind === "reversible")
        releaseInverse(adapter, interpretation.inverse, "discarded");
      return { status: "committed", receipt, entryId: entry.id };
    }
    entry.state =
      interpretation.kind === "irreversible"
        ? interpretation
        : { kind: "ready", inverse: interpretation.inverse };
    weigh(entry);
    if (direction !== "forward") target.push(entry);
    trim(owner);
    publish();
    return { status: "committed", receipt, entryId: entry.id };
  };
  const send = async (
    owner: typeof scope,
    attempt: FrozenAttempt,
  ): Promise<HistoryCommandResolution<Receipt>> => {
    const { adapter } = attempt.entry;
    const askedAgain = failureOf(attempt.entry.state)?.kind === "unconfirmed";
    if (attempt.direction === "forward") observeEntry(attempt.entry.id, { status: "submitted" });
    owner.activeReplay = attempt;
    attempt.entry.state = {
      kind: "pending",
      phase: "submitting",
      inverse: attempt.originalInverse,
      failure: failureOf(attempt.entry.state),
    };
    if (owner === scope) publish();
    let outcome: HistoryCommandOutcome<Receipt>;
    try {
      outcome = await adapter.submit(attempt.request);
    } catch (error) {
      outcome = { kind: "unknown", reason: reasonOf(error) };
    }
    if (outcome.kind === "committed") {
      finishAttempt(owner, attempt);
      return installReceipt(owner, attempt, outcome.receipt);
    }
    if (outcome.kind === "unknown") {
      if (attempt.abandoned) {
        finishAttempt(owner, attempt);
        attempt.entry.state = {
          kind: "blocked",
          reason: neverConfirmedReason(attempt.entry.label, attempt.direction),
          failure: { kind: "unconfirmed", direction: attempt.direction, reason: outcome.reason },
        };
        if (owner === scope) publish();
        return { status: "blocked", reason: attempt.entry.state.reason };
      }
      if (owner !== scope || closed) {
        finishAttempt(owner, attempt);
        return { status: "recovering", reason: outcome.reason };
      }
      attempt.entry.state = {
        kind: "pending",
        phase: "recovering",
        inverse: attempt.originalInverse,
        failure: { kind: "unconfirmed", direction: attempt.direction, reason: outcome.reason },
      };
      owner.uncertain = attempt;
      if (owner === scope) publish();
      return { status: "recovering", reason: outcome.reason };
    }
    finishAttempt(owner, attempt);
    if (outcome.kind === "unrecoverable" && attempt.direction === "forward") {
      // Expiry without a receipt proves neither commit nor non-commit. Retire
      // the attempt, but keep the action in sight and never prepare a new identity.
      attempt.entry.state = {
        kind: "blocked",
        reason: neverConfirmedReason(attempt.entry.label, attempt.direction),
        failure: { kind: "unconfirmed", direction: attempt.direction, reason: outcome.reason },
      };
      if (owner === scope) {
        fork(owner, attempt.entry.id);
        publish();
      }
      return { status: "blocked", reason: outcome.reason };
    }
    // Whoever asked is being told, so an Undo or Redo that came to nothing is given up at once.
    remove(owner.undo, attempt.entry);
    remove(owner.redo, attempt.entry);
    if (attempt.originalInverse !== undefined && !attempt.abandoned)
      releaseInverse(adapter, attempt.originalInverse, "discarded");
    if (owner === scope) publish();
    const refused = outcome.kind === "rejected";
    // Whoever asked for it has only heard that nobody knew yet.
    if (askedAgain)
      options.onNotice?.({
        kind: refused ? "refused" : "unconfirmed",
        direction: attempt.direction,
        label: attempt.entry.label,
        reason: outcome.reason,
      });
    return { status: refused ? "rejected" : "blocked", reason: outcome.reason };
  };
  const prepare = async (
    owner: typeof scope,
    entry: Slot,
    direction: FrozenAttempt["direction"],
    preparation: () => Promise<HistoryPreparation<Request, Receipt>>,
    originalInverse?: Inverse,
    branch = owner.branch,
  ): Promise<HistoryCommandResolution<Receipt>> => {
    const { adapter } = entry;
    if (direction === "forward") observeEntry(entry.id, { status: "preparing" });
    if (adapter.available?.() === false || !retains(owner, entry)) {
      remove(owner.undo, entry);
      remove(owner.redo, entry);
      if (owner === scope) publish();
      return { status: "rejected", reason: say("closed") };
    }
    entry.state = {
      kind: "pending",
      phase: "preparing",
      inverse: originalInverse,
      failure: failureOf(entry.state),
    };
    publish();
    let request: Request;
    let bytes: number;
    try {
      const prepared = await preparation();
      if (prepared.kind === "complete")
        return installReceipt(
          owner,
          { entry, direction, branch, originalInverse },
          prepared.receipt,
        );
      request = structuredClone(prepared.request);
      bytes = byteLength(request);
      if (requestBytes + bytes > limits.maxRequestBytes) throw new Error(say("tooLarge"));
    } catch (error) {
      if (direction === "forward" || entry.retired || !retains(owner, entry)) {
        remove(owner.undo, entry);
        remove(owner.redo, entry);
        if (originalInverse !== undefined) releaseInverse(adapter, originalInverse, "discarded");
      } else
        entry.state = {
          kind: "blocked",
          reason: reasonOf(error),
          inverse: originalInverse,
          failure: { kind: "replay-failed", direction, reason: reasonOf(error) },
        };
      if (owner === scope) publish();
      return { status: "rejected", reason: reasonOf(error) };
    }
    if (owner !== scope || closed || adapter.available?.() === false || !retains(owner, entry)) {
      remove(owner.undo, entry);
      remove(owner.redo, entry);
      if (originalInverse !== undefined) releaseInverse(adapter, originalInverse, "discarded");
      return { status: "rejected", reason: say("closed") };
    }
    const attempt = { entry, direction, request, bytes, branch, originalInverse };
    requestBytes += bytes;
    owner.attempts.set(entry.id, attempt);
    return send(owner, attempt);
  };
  const replay = async (
    owner: typeof scope,
    direction: SurfaceHistoryDirection,
    throughEntryId: number,
    targetEntryId?: number,
    retry = false,
  ): Promise<HistoryCommandResolution<Receipt>> => {
    const branch = owner.branch;
    while (true) {
      if (owner !== scope || closed) return { status: "rejected", reason: say("cleared") };
      const local = replayLocal(owner, direction, throughEntryId, targetEntryId, true);
      if (local) return local.result;
      const entry = owner[direction].findLast((candidate) => candidate.id <= throughEntryId);
      if (!entry || (targetEntryId !== undefined && targetEntryId !== entry.id))
        return { status: "noop" };
      const state = entry.state;
      if (state.kind === "pending") return { status: "blocked", reason: say("confirming") };
      if (state.kind === "irreversible") {
        pass(owner, entry, direction);
        return {
          status: "blocked",
          reason: irreversibleReason(entry.label, direction, state.tooLarge),
        };
      }
      if (state.kind === "blocked" && !canTryAgain(state)) {
        pass(owner, entry, direction);
        return { status: "blocked", reason: state.reason };
      }
      const inverse = state.inverse!;
      const settle = (resolution: HistoryCommandResolution<Receipt>) => {
        // Trying again may help once. A retry someone asks for by name stays theirs to repeat.
        if (!retry && state.kind === "blocked" && canTryAgain(entry.state) && retains(owner, entry))
          pass(owner, entry, direction);
        return resolution;
      };
      owner.activeReplay = { entry, direction, branch };
      if (owner === scope) publish();
      if (entry.adapter.checkInverse) {
        const available = await checkInverse(owner, entry, inverse);
        if (available === "changed") continue;
        if (available !== "ready") return settle({ status: "blocked", reason: available.reason });
      }
      const resolution = await prepare(
        owner,
        entry,
        direction,
        () => entry.adapter.prepareInverse(inverse),
        inverse,
        branch,
      );
      if (resolution.status !== "noop") return settle(resolution);
    }
  };
  const checkInverse = async (owner: typeof scope, entry: Slot, inverse: Inverse) => {
    const state = entry.state;
    const stale = () => owner !== scope || !retains(owner, entry) || entry.state !== state;
    let checked: Awaited<ReturnType<NonNullable<Adapter["checkInverse"]>>>;
    try {
      checked = await entry.adapter.checkInverse!(inverse);
    } catch (error) {
      if (stale()) return "changed" as const;
      entry.state = {
        kind: "blocked",
        reason: reasonOf(error),
        inverse,
        failure: {
          kind: "replay-failed",
          direction: owner.activeReplay?.direction ?? "undo",
          reason: reasonOf(error),
        },
      };
      publish();
      return { reason: reasonOf(error) };
    }
    if (stale()) return "changed" as const;
    if (checked.state === "ready") return "ready" as const;
    reconcile({ entryId: entry.id, expectedInverse: inverse, state: checked.state });
    return "changed" as const;
  };
  const replayLocal = (
    owner: typeof scope,
    direction: SurfaceHistoryDirection,
    throughEntryId: number,
    targetEntryId?: number,
    inExecutor = false,
  ): HistoryCommandHandle<Receipt> | undefined => {
    if (
      closed ||
      replayingLocal ||
      owner.uncertain ||
      (!inExecutor &&
        (owner.queue.length > 0 || (owner.active !== null && owner.active !== "forward")))
    )
      return;
    let consumed = false;
    while (true) {
      const entry = owner[direction].findLast((candidate) => candidate.id <= throughEntryId);
      if (!entry) return consumed ? immediate("noop") : undefined;
      if (targetEntryId !== undefined && targetEntryId !== entry.id) return immediate("noop");
      if (entry.state.kind !== "ready" || !entry.adapter.replayLocal) return;
      const branch = owner.branch;
      const originalInverse = entry.state.inverse;
      let result: ReturnType<NonNullable<Adapter["replayLocal"]>>;
      replayingLocal = true;
      try {
        result = entry.adapter.replayLocal(entry.state.inverse, direction);
      } catch (error) {
        report(error, entry.adapter);
        pass(owner, entry, direction);
        return immediate("blocked", reasonOf(error));
      } finally {
        replayingLocal = false;
      }
      if (result.kind === "defer") return;
      const resolution = installReceipt(
        owner,
        { entry, direction, branch, originalInverse },
        result.receipt,
      );
      if (resolution.status === "noop") {
        consumed = true;
        continue;
      }
      return {
        accepted: true,
        entryId: entry.id,
        result: Promise.resolve(resolution),
        observe: commandObservation<Receipt>(resolution).observe,
      };
    }
  };
  const cancel = (jobs: readonly Job<Receipt>[], reason: string) => {
    for (const job of jobs) job.complete({ status: "rejected", reason });
  };
  const reset = () => {
    const previous = scope;
    for (const observation of observations.values()) observation.update({ status: "revoked" });
    observations.clear();
    cancel(previous.queue.splice(0), say("cleared"));
    for (const entry of [...previous.undo, ...previous.redo]) discard(previous, entry);
    if (previous.uncertain) finishAttempt(previous, previous.uncertain);
    previous.undo.length = 0;
    previous.redo.length = 0;
    scope = makeScope(previous.generation + 1);
    publish();
  };
  const reconcile: SurfaceHistory<Intent, Receipt, Inverse>["reconcile"] = ({
    entryId,
    expectedInverse,
    state,
  }) => {
    if (closed || replayingLocal) return false;
    const entry = [...scope.undo, ...scope.redo].find((candidate) => candidate.id === entryId);
    if (!entry || entry.state.kind === "pending" || entry.state.inverse !== expectedInverse)
      return false;
    if (state === "superseded") {
      remove(scope.undo, entry);
      remove(scope.redo, entry);
      releaseInverse(entry.adapter, expectedInverse, "consumed");
    } else {
      entry.state = { kind: "irreversible", inverse: expectedInverse };
    }
    publish();
    return true;
  };
  // A newly mounted native engine may expose history that predates everything
  // already observed by this interaction realm. Keep those captures behind the
  // live frontier so mounting an embedded editor cannot steal the next Undo or
  // Redo from a newer cross-surface action.
  const adopt = (initialCaptures: typeof options.initialCaptures) => {
    for (const direction of ["undo", "redo"] as const) {
      const captures = [...(initialCaptures?.[direction] ?? [])];
      const adopted: Slot[] = [];
      for (const { intent, receipt } of captures.toReversed()) {
        const adapter =
          typeof options.adapter === "function" ? options.adapter(intent) : options.adapter;
        const interpretation = interpret(adapter, receipt);
        if (interpretation.kind === "noop") continue;
        const entry: Slot = {
          id: --historicalSequence,
          local: true,
          label: adapter.describe(intent),
          location: adapter.locate?.() ?? null,
          adapter,
          bytes: 0,
          state:
            interpretation.kind === "reversible"
              ? { kind: "ready", inverse: interpretation.inverse }
              : interpretation,
        };
        weigh(entry);
        adopted.unshift(entry);
      }
      scope[direction].unshift(...adopted);
    }
    trim(scope);
    publish();
  };
  adopt(options.initialCaptures);
  snapshot = readSnapshot();
  const retainedFor = (matches: (adapter: Adapter) => boolean) =>
    (["undo", "redo"] as const).flatMap((direction) =>
      scope[direction]
        .filter((entry) => matches(entry.adapter))
        .map((entry) => ({
          entryId: entry.id,
          direction,
          state: entry.state.kind,
          inverse: entry.state.inverse,
        })),
    );
  return {
    retained: () => retainedFor(() => true),
    retainedFor,
    adopt,
    retire: (matches) => {
      const own = (entry: Slot) => matches(entry.adapter);
      const lost = { undo: endingWith(own, "undo"), redo: endingWith(own, "redo") };
      if (lost.undo.length + lost.redo.length === 0) return;
      // An Undo still waiting for its turn was meant for what has just gone.
      const meantFor = (job: Job<Receipt>) =>
        job.direction !== "forward" && lost[job.direction].length > 0;
      const waiting = scope.queue.splice(0);
      scope.queue.push(...waiting.filter((job) => !meantFor(job)));
      cancel(waiting.filter(meantFor), say("closed"));
      for (const entry of new Set([...lost.undo, ...lost.redo])) {
        entry.retired = true;
        // Another participant's action runs to its end; only reversing it is no longer possible.
        if (entry.state.kind === "pending" && !own(entry)) continue;
        observeEntry(entry.id, { status: "revoked" });
        // Sent/uncertain attempts remain visible until exact resolution. Removing
        // them would make an unknown durable outcome look like empty history.
        const attempt = scope.attempts.get(entry.id);
        if (attempt) {
          if (!entry.adapter.abandon || attempt.abandoned) continue;
          attempt.abandoned = true;
          try {
            retainRelease(
              entry.adapter.abandon(attempt.request, attempt.originalInverse),
              entry.adapter,
            );
          } catch (error) {
            report(error, entry.adapter);
          }
          entry.state = {
            kind: "blocked",
            reason: neverConfirmedReason(entry.label, attempt.direction),
            failure: {
              kind: "unconfirmed",
              direction: attempt.direction,
              reason: say("closedUnconfirmed"),
            },
          };
          if (scope.uncertain === attempt) finishAttempt(scope, attempt);
          continue;
        }
        if (failureOf(entry.state)?.kind === "unconfirmed") continue;
        remove(scope.undo, entry);
        remove(scope.redo, entry);
        discard(scope, entry);
      }
      publish();
    },
    reconcile,
    capture: (intent, receipt) => {
      const adapter =
        typeof options.adapter === "function" ? options.adapter(intent) : options.adapter;
      if (closed || adapter.available?.() === false) {
        const interpretation = interpret(adapter, receipt);
        if (interpretation.kind === "reversible")
          releaseInverse(adapter, interpretation.inverse, "discarded");
        return { status: "rejected", reason: say("closed") };
      }
      const owner = scope;
      const entry: Slot = {
        id: ++sequence,
        local: true,
        label: adapter.describe(intent),
        location: adapter.locate?.() ?? null,
        bytes: 128,
        adapter,
        state: { kind: "pending", phase: "preparing" },
      };
      owner.undo.push(entry);
      return installReceipt(owner, { entry, direction: "forward", branch: owner.branch }, receipt);
    },
    refreshCapture: (entryId) => {
      const entry = scope.undo.at(-1);
      if (closed || replayingLocal || !entry?.local || entry.id !== entryId) return false;
      if (entry.state.kind !== "ready") return false;
      // A grouped edit is a new content branch even though its capture identity stays stable.
      fork(scope, ++sequence);
      weigh(entry);
      trim(scope);
      publish();
      return true;
    },
    execute: (intent) => {
      const reason = unavailable();
      if (reason) return immediate("rejected", reason);
      const owner = scope;
      const adapter =
        typeof options.adapter === "function" ? options.adapter(intent) : options.adapter;
      const entry: Slot = {
        id: ++sequence,
        local: false,
        label: adapter.describe(intent),
        location: adapter.locate?.() ?? null,
        bytes: 128,
        adapter,
        state: { kind: "pending", phase: "preparing" },
      };
      owner.undo.push(entry);
      publish();
      return enqueue(owner, entry.id, "forward", () =>
        prepare(owner, entry, "forward", () => adapter.prepare(intent)),
      );
    },
    request: (direction, targetEntryId) => {
      const local = replayLocal(scope, direction, sequence, targetEntryId);
      if (local) return local;
      const reason = unavailable();
      if (reason) return immediate("blocked", reason);
      const owner = scope;
      const throughEntryId = sequence;
      const entry = pendingOppositeEntry(direction) ?? owner[direction].at(-1);
      if (!entry) return immediate("noop");
      return enqueue(owner, entry.id, direction, () =>
        replay(owner, direction, throughEntryId, targetEntryId),
      );
    },
    recover: (target) => {
      const issue = attention.find(
        (candidate) =>
          candidate.canRetry &&
          (!target ||
            (candidate.generation === target.generation &&
              candidate.entryId === target.entryId &&
              candidate.direction === target.direction)),
      );
      if (!issue) return immediate("noop");
      if (scope.active) return immediate("blocked", say("confirming"));
      const owner = scope;
      if (owner.uncertain) {
        const attempt = owner.uncertain;
        owner.uncertain = null;
        // Recovery precedes dependent queued commands and reuses the frozen request.
        const waiting = owner.queue.splice(0);
        const handle = enqueue(owner, attempt.entry.id, attempt.direction, () =>
          send(owner, attempt),
        );
        owner.queue.push(...waiting);
        return handle;
      }
      const { direction, entryId } = issue;
      // Only an Undo or Redo can fail to be prepared and stay for another try.
      if (direction === "forward") return immediate("noop");
      return enqueue(owner, entryId, direction, () =>
        replay(owner, direction, sequence, entryId, true),
      );
    },
    snapshot: () => snapshot,
    attention: () => attention,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset,
    close: () => {
      if (closed) return;
      closed = true;
      reset();
    },
    whenIdle: () =>
      isIdle() ? Promise.resolve() : new Promise<void>((complete) => idleWaiters.add(complete)),
  };
};

export type HistoryReplayResolution =
  | { readonly status: "committed"; readonly entryId: number }
  | Exclude<HistoryCommandResolution<unknown>, { readonly status: "committed" }>;
export interface HistoryReplayHandle {
  readonly accepted: boolean;
  readonly entryId: number | null;
  readonly result: Promise<HistoryReplayResolution>;
}
export interface HistoryBindingOptions<Intent, Request, Receipt, Inverse> {
  readonly adapter:
    | HistoryContentAdapter<Intent, Request, Receipt, Inverse>
    | ((intent: Intent) => HistoryContentAdapter<Intent, Request, Receipt, Inverse>);
  readonly retainedIdentityCount?: () => number;
  readonly initialCaptures?: Partial<
    Record<
      SurfaceHistoryDirection,
      readonly { readonly intent: Intent; readonly receipt: Receipt }[]
    >
  >;
  readonly breakCapture?: () => void;
  readonly onCommitted?: HistoryContentAdapter<Intent, Request, Receipt, Inverse>["onCommitted"];
  readonly onError?: (error: unknown) => void;
}
export interface InteractionHistoryBinding<Intent, Receipt, Inverse> extends Omit<
  SurfaceHistory<Intent, Receipt, Inverse>,
  "request" | "recover"
> {
  /** Call before the native engine decides whether to extend its current group. */
  beginLocalCapture(): void;
  request(direction: SurfaceHistoryDirection, targetEntryId?: number): HistoryReplayHandle;
  recover(target?: HistoryAttentionTarget): HistoryReplayHandle;
}
export interface InteractionHistory {
  bind<Intent, Request, Receipt, Inverse>(
    options: HistoryBindingOptions<Intent, Request, Receipt, Inverse>,
  ): InteractionHistoryBinding<Intent, Receipt, Inverse>;
  request(direction: SurfaceHistoryDirection, targetEntryId?: number): HistoryReplayHandle;
  recover(target?: HistoryAttentionTarget): HistoryReplayHandle;
  snapshot(): SurfaceHistorySnapshot;
  attention(): readonly HistoryAttention[];
  subscribe(listener: () => void): () => void;
  reset(): void;
  close(): void;
  whenIdle(): Promise<void>;
}

type ErasedAdapter = HistoryContentAdapter<unknown, unknown, unknown, unknown>;
interface BoundIntent {
  readonly adapter: ErasedAdapter;
  readonly intent: unknown;
}
const replayHandle = (handle: HistoryCommandHandle<unknown>): HistoryReplayHandle => ({
  accepted: handle.accepted,
  entryId: handle.entryId,
  result: handle.result.then((result) =>
    result.status === "committed" ? { status: "committed", entryId: result.entryId } : result,
  ),
});

/** One chronological engine; typed bindings own content resources, not history lists.
 * Type erasure is confined here: each slot keeps the adapter that accepted its
 * original values. Requests and inverse objects are never wrapped or reconstructed.
 */
export const createInteractionHistory = (
  options: {
    readonly limits?: Partial<Limits>;
    readonly onError?: (error: unknown) => void;
    readonly onNotice?: (notice: HistoryNotice) => void;
  } = {},
): InteractionHistory => {
  const participants = new Set<{
    readonly breakCapture?: () => void;
    readonly retainedIdentityCount?: () => number;
  }>();
  let capturing: { readonly breakCapture?: () => void } | undefined;
  const breakCapture = () => {
    const previous = capturing;
    capturing = undefined;
    previous?.breakCapture?.();
  };
  const engine = createHistoryEngine<BoundIntent, unknown, unknown, unknown>({
    ...options,
    retainedIdentityCount: () =>
      [...participants].reduce(
        (total, participant) => total + (participant.retainedIdentityCount?.() ?? 0),
        0,
      ),
    adapter: (action) => ({
      ...action.adapter,
      describe: () => action.adapter.describe(action.intent),
      prepare: () => action.adapter.prepare(action.intent),
    }),
  });
  const request: InteractionHistory["request"] = (direction, target) => {
    breakCapture();
    return replayHandle(engine.request(direction, target));
  };
  const recover = (target?: HistoryAttentionTarget) => {
    breakCapture();
    return replayHandle(engine.recover(target));
  };
  const reset = () => {
    breakCapture();
    engine.reset();
  };
  return {
    bind: <Intent, Request, Receipt, Inverse>(
      binding: HistoryBindingOptions<Intent, Request, Receipt, Inverse>,
    ) => {
      let closed = false;
      // Adapter membership is a weak resource identity index, never chronology.
      const adapters = new WeakSet<object>();
      participants.add(binding);
      const action = (intent: Intent): BoundIntent => {
        const adapter =
          typeof binding.adapter === "function" ? binding.adapter(intent) : binding.adapter;
        const wrapped: HistoryContentAdapter<Intent, Request, Receipt, Inverse> = {
          ...adapter,
          onError: binding.onError ?? adapter.onError,
          available: () => !closed && adapter.available?.() !== false,
          onCommitted: (receipt, direction) => {
            if (closed) return;
            return (binding.onCommitted ?? adapter.onCommitted)?.(receipt, direction);
          },
        };
        // The engine specializes prepare/describe to the accepted intent. Keep
        // identity tagging on the shared callback rather than the copied object.
        adapters.add(wrapped.available!);
        return { intent, adapter: wrapped as ErasedAdapter };
      };
      const matches = (adapter: HistoryContentAdapter<BoundIntent, unknown, unknown, unknown>) =>
        !!adapter.available && adapters.has(adapter.available);
      const retained = () =>
        engine.retainedFor(matches) as readonly HistoryRetainedEntry<Inverse>[];
      const beginLocalCapture = () => {
        if (closed || capturing === binding) return;
        breakCapture();
        binding.breakCapture?.();
        capturing = binding;
      };
      const rejectClosed = () => {
        const rejected = { status: "rejected" as const, reason: say("closed") };
        return {
          accepted: false,
          entryId: null,
          observe: commandObservation<never>(rejected).observe,
          result: Promise.resolve(rejected),
        };
      };
      if (binding.initialCaptures) {
        const captures = binding.initialCaptures;
        engine.adopt(
          Object.fromEntries(
            (["undo", "redo"] as const).map((direction) => [
              direction,
              (captures[direction] ?? []).map(({ intent, receipt }) => ({
                intent: action(intent),
                receipt,
              })),
            ]),
          ),
        );
      }
      return {
        execute: (intent: Intent) => {
          if (closed) return rejectClosed();
          breakCapture();
          return engine.execute(action(intent)) as HistoryCommandHandle<Receipt>;
        },
        capture: (intent: Intent, receipt: Receipt) => {
          return engine.capture(action(intent), receipt) as HistoryCommandResolution<Receipt>;
        },
        beginLocalCapture,
        refreshCapture: (entryId: number) =>
          retained().some((entry) => entry.entryId === entryId) && engine.refreshCapture(entryId),
        retained,
        reconcile: (input: Parameters<SurfaceHistory<Intent, Receipt, Inverse>["reconcile"]>[0]) =>
          retained().some((entry) => entry.entryId === input.entryId) && engine.reconcile(input),
        request: (direction: SurfaceHistoryDirection, target?: number) =>
          closed ? rejectClosed() : request(direction, target),
        recover: (target) => (closed ? rejectClosed() : recover(target)),
        snapshot: engine.snapshot,
        attention: engine.attention,
        subscribe: engine.subscribe,
        reset: () => {
          if (!closed) reset();
        },
        close: () => {
          if (closed) return;
          closed = true;
          if (capturing === binding) breakCapture();
          engine.retire(matches);
          participants.delete(binding);
        },
        whenIdle: engine.whenIdle,
      };
    },
    request,
    recover,
    snapshot: engine.snapshot,
    attention: engine.attention,
    subscribe: engine.subscribe,
    reset,
    close: () => {
      breakCapture();
      engine.close();
      participants.clear();
    },
    whenIdle: engine.whenIdle,
  };
};

/** Standalone compatibility for a surface that is not attached to a shared realm. */
export const createSurfaceHistory = <Intent, Request, Receipt, Inverse>(
  options: {
    readonly limits?: Partial<Limits>;
  } & HistoryBindingOptions<Intent, Request, Receipt, Inverse>,
): SurfaceHistory<Intent, Receipt, Inverse> => createHistoryEngine(options);
