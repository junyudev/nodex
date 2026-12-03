import {
  isLibraryImportActive,
  type LibraryImportDetail,
  type LibraryImportPreviewResult,
  type LibraryImportSourceKind,
  type LibraryImportStartInput,
  type LibraryImportSummary,
} from "../../../shared/library-import";

/**
 * Imports cross Main to Core, which reads the chosen path and owns every import. Expected
 * refusals of a source arrive as typed preview failures; commands reject only for transport
 * and programming errors.
 */
export interface LibraryImportRuntime {
  /** Asks for a source of this kind with the system picker; `null` when dismissed. */
  readonly pickSource: (kind: LibraryImportSourceKind) => Promise<string | null>;
  readonly preview: (sourcePath: string) => Promise<LibraryImportPreviewResult>;
  readonly start: (input: LibraryImportStartInput) => Promise<LibraryImportSummary>;
  /** Recent imports, newest first. */
  readonly list: () => Promise<readonly LibraryImportSummary[]>;
  readonly read: (importId: string) => Promise<LibraryImportDetail | null>;
  readonly cancel: (importId: string) => Promise<LibraryImportSummary>;
  /** Continues a stopped import and tries its failed items again. */
  readonly retry: (importId: string) => Promise<LibraryImportSummary>;
}

export interface LibraryImportSnapshot {
  readonly imports: readonly LibraryImportSummary[];
  readonly loaded: boolean;
  readonly loadError: string | null;
  /** Reports of settled imports, read on demand. */
  readonly details: ReadonlyMap<string, LibraryImportDetail>;
}

export interface LibraryImportOwner {
  readonly runtime: LibraryImportRuntime;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => LibraryImportSnapshot;
  readonly refresh: () => void;
  readonly start: (input: LibraryImportStartInput) => Promise<LibraryImportSummary>;
  readonly cancel: (importId: string) => Promise<void>;
  readonly retry: (importId: string) => Promise<void>;
  /** Reads an import's report again, such as when its review opens. */
  readonly loadDetail: (importId: string) => void;
  /**
   * Called once when an import this window started settles, so the window that asked can say
   * so even after its dialog closed.
   */
  readonly onSettled: (listener: (summary: LibraryImportSummary) => void) => () => void;
}

const EMPTY: LibraryImportSnapshot = {
  imports: [],
  loaded: false,
  loadError: null,
  details: new Map(),
};

export interface LibraryImportOwnerOptions {
  readonly runtime: LibraryImportRuntime;
  /** How often active imports are read again. */
  readonly pollMs?: number;
  readonly describeError?: (error: unknown) => string;
}

export function createLibraryImportOwner({
  runtime,
  pollMs = 1000,
  describeError = (error) => (error instanceof Error ? error.message : String(error)),
}: LibraryImportOwnerOptions): LibraryImportOwner {
  let snapshot = EMPTY;
  const listeners = new Set<() => void>();
  const settledListeners = new Set<(summary: LibraryImportSummary) => void>();
  const startedHere = new Set<string>();
  let readSequence = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  const publish = (next: Partial<LibraryImportSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const hasActive = () => snapshot.imports.some((summary) => isLibraryImportActive(summary.state));

  const schedulePoll = () => {
    if (pollTimer !== null) return;
    const watchingStarted = [...startedHere].some((importId) =>
      snapshot.imports.some(
        (summary) => summary.importId === importId && isLibraryImportActive(summary.state),
      ),
    );
    if (!hasActive() || (listeners.size === 0 && !watchingStarted)) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      refresh();
    }, pollMs);
  };

  const merge = (incoming: readonly LibraryImportSummary[]) => {
    const previous = new Map(snapshot.imports.map((summary) => [summary.importId, summary]));
    for (const summary of incoming) {
      const before = previous.get(summary.importId);
      const settled =
        !isLibraryImportActive(summary.state) &&
        (before === undefined || isLibraryImportActive(before.state));
      if (settled && startedHere.delete(summary.importId)) {
        loadDetail(summary.importId);
        for (const listener of settledListeners) listener(summary);
      }
    }
    publish({ imports: incoming, loaded: true, loadError: null });
  };

  const upsert = (summary: LibraryImportSummary) => {
    const rest = snapshot.imports.filter(({ importId }) => importId !== summary.importId);
    merge([summary, ...rest].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)));
  };

  function refresh() {
    const sequence = ++readSequence;
    runtime.list().then(
      (imports) => {
        if (sequence !== readSequence) return;
        merge(imports);
        schedulePoll();
      },
      (error: unknown) => {
        if (sequence !== readSequence) return;
        publish({ loaded: true, loadError: describeError(error) });
      },
    );
  }

  function loadDetail(importId: string) {
    runtime.read(importId).then(
      (detail) => {
        if (!detail) return;
        const details = new Map(snapshot.details);
        details.set(importId, detail);
        publish({ details });
      },
      () => {},
    );
  }

  return {
    runtime,
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) refresh();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    refresh,
    start: async (input) => {
      const summary = await runtime.start(input);
      startedHere.add(summary.importId);
      upsert(summary);
      schedulePoll();
      return summary;
    },
    cancel: async (importId) => {
      upsert(await runtime.cancel(importId));
    },
    retry: async (importId) => {
      const summary = await runtime.retry(importId);
      startedHere.add(importId);
      upsert(summary);
      schedulePoll();
    },
    loadDetail,
    onSettled: (listener) => {
      settledListeners.add(listener);
      return () => {
        settledListeners.delete(listener);
      };
    },
  };
}
