import { getIntl, type IntlShape } from "@/lib/i18n";
import { useSyncExternalStore } from "react";
import type {
  TerminalAttachRequest,
  TerminalAttachedEvent,
  TerminalCreateRequest,
  TerminalDataEvent,
  TerminalErrorEvent,
  TerminalExitEvent,
  TerminalInitLogEvent,
  TerminalRunActionRequest,
  TerminalSessionSnapshot,
  TerminalSize,
  TerminalTakeOverViewRequest,
  TerminalViewLeaseResult,
  TerminalViewLeaseRevokedEvent,
} from "../../shared/types";
import { appendTextTail } from "../../shared/bounded-text";
import {
  advanceTerminalScreenMode,
  type AlternateScreenMode,
  type TerminalScreenMode,
} from "../../shared/terminal-screen-mode";
import type { TerminalRenderer } from "./terminal-renderer";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
  invokeRendererQuery,
} from "./renderer-command";

export const TERMINAL_RENDERER_BUFFER_LIMIT = 16_000;

const createTerminalCommand = defineRendererCommand({
  key: "terminal.create",
  channel: "terminal-create",
  authority: "main",
  owner: "TerminalSessionStore",
  protocol: { kind: "returned_value" },
});

const runTerminalActionCommand = defineRendererCommand({
  key: "terminal.run_action",
  channel: "terminal-run-action",
  authority: "main",
  owner: "TerminalSessionStore",
  protocol: { kind: "pending_operation" },
});

const killTerminalCommand = defineRendererCommand({
  key: "terminal.kill",
  channel: "terminal-kill",
  authority: "main",
  owner: "TerminalSessionStore",
  protocol: { kind: "pending_operation" },
});

export type TerminalStoreEvent =
  | { type: "data"; sessionId: string; data: string }
  | { type: "init-log"; sessionId: string; data: string; snapshot: TerminalSessionSnapshot }
  | { type: "attached"; sessionId: string; snapshot: TerminalSessionSnapshot }
  | { type: "error"; sessionId: string; message: string }
  | {
      type: "lease-conflict";
      sessionId: string;
      generation: number;
      ownerWindowSessionId: string;
    }
  | { type: "lease-acquired"; sessionId: string; generation: number }
  | {
      type: "exit";
      sessionId: string;
      exitCode: number | null;
      reason: "exited" | "killed";
    };

type TerminalStoreListener = (event: TerminalStoreEvent) => void;
interface TerminalRegistration {
  onAttach?: (cwd: string | null, shell: string | null) => void;
  onDetach?: () => void;
}

export type TerminalWriteSource = "user" | "terminal-generated";
type TerminalExitListener = (event: { sessionId: string; exitCode: number | null }) => void;
type StoreVersionListener = () => void;

interface RendererTerminalRecord {
  snapshot: TerminalSessionSnapshot;
  attached: boolean;
  viewRequestId: string | null;
  leaseGeneration: number | null;
  runtimeGeneration: number | null;
  replayBuffer: string | null;
  clearOffsets: number[];
  screenMode: TerminalScreenMode;
  interacted: boolean;
  fixedTitle: string | null;
  rawShellTitle: string | null;
  error: string | null;
  pendingWrites: string[];
  lastResize: TerminalSize | null;
  leaseConflict: {
    generation: number;
    ownerWindowSessionId: string;
  } | null;
}

function createEmptySnapshot(sessionId: string): TerminalSessionSnapshot {
  return {
    sessionId,
    conversationId: null,
    projectSessionId: null,
    osPid: null,
    cpuPercent: null,
    rssKb: null,
    childProcessCount: null,
    processMetricsSampledAtMs: null,
    cwd: null,
    shell: null,
    title: null,
    backendKind: "local",
    buffer: "",
    truncated: false,
    exited: false,
    exitCode: null,
    viewLease: null,
  };
}

function appendBoundedBuffer(
  current: string,
  incoming: string,
): { buffer: string; truncated: boolean } {
  const next = appendTextTail({
    current,
    delta: incoming,
    maxChars: TERMINAL_RENDERER_BUFFER_LIMIT,
  });
  return {
    buffer:
      Math.max(incoming.length, current.length) > TERMINAL_RENDERER_BUFFER_LIMIT * 2
        ? structuredClone(next.text)
        : next.text,
    truncated: next.didTruncate,
  };
}

function getPathBasename(pathname: string | null): string | null {
  const trimmed = pathname?.trim();
  if (!trimmed) return null;

  const normalized = trimmed.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  const basename = index >= 0 ? normalized.slice(index + 1) : normalized;
  return basename.length > 0 ? basename : null;
}

function stripControls(text: string): string {
  return text.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}

function deriveTitle(raw: string, cwd: string | null): string | null {
  const title = stripControls(raw);
  if (!title) return null;
  const path = stripControls(cwd ?? "");
  if (!path) return title;
  const base = getPathBasename(path);
  if (title === path || title === base) return null;
  for (const separator of [": ", " — ", " - ", " | "]) {
    if (title.startsWith(path + separator))
      return title.slice(path.length + separator.length).trim();
    if (base && title.startsWith(base + separator))
      return title.slice(base.length + separator.length).trim();
  }
  return title;
}

function hasApi(): boolean {
  return typeof window !== "undefined" && Boolean(window.api);
}

export class TerminalSessionStore {
  private readonly records = new Map<string, RendererTerminalRecord>();
  private readonly renderers = new Map<string, TerminalRenderer>();
  private readonly registrations = new Map<string, TerminalRegistration>();
  private readonly listenersBySession = new Map<string, Set<TerminalStoreListener>>();
  private readonly exitListeners = new Set<TerminalExitListener>();
  private readonly versionListeners = new Set<StoreVersionListener>();
  // A release must settle before a same-ID acquire. Once settled, this lane retains no ID.
  private readonly pendingControls = new Map<string, Promise<unknown>>();
  private eventUnsubscribers: Array<() => void> = [];
  private eventSubscriptionsReady = false;
  private version = 0;

  ensureEventSubscriptions(): void {
    if (this.eventSubscriptionsReady || !hasApi()) return;
    this.eventSubscriptionsReady = true;

    this.eventUnsubscribers = [
      window.api!.on("terminal-data", (payload) => {
        this.handleData(payload as TerminalDataEvent);
      }),
      window.api!.on("terminal-init-log", (payload) => {
        this.handleInitLog(payload as TerminalInitLogEvent);
      }),
      window.api!.on("terminal-attached", (payload) => {
        this.handleAttached(payload as TerminalAttachedEvent);
      }),
      window.api!.on("terminal-error", (payload) => {
        this.handleError(payload as TerminalErrorEvent);
      }),
      window.api!.on("terminal-exit", (payload) => {
        this.handleExit(payload as TerminalExitEvent);
      }),
      window.api!.on("terminal-view-lease-revoked", (payload) => {
        this.handleLeaseRevoked(payload as TerminalViewLeaseRevokedEvent);
      }),
    ];
  }

  disposeEventSubscriptions(): void {
    for (const unsubscribe of this.eventUnsubscribers) {
      unsubscribe();
    }
    this.eventUnsubscribers = [];
    this.eventSubscriptionsReady = false;
  }

  getSnapshot(sessionId: string): TerminalSessionSnapshot {
    return this.records.get(sessionId)?.snapshot ?? createEmptySnapshot(sessionId);
  }

  getError(sessionId: string): string | null {
    return this.records.get(sessionId)?.error ?? null;
  }

  getLeaseConflict(sessionId: string): {
    generation: number;
    ownerWindowSessionId: string;
  } | null {
    return this.records.get(sessionId)?.leaseConflict ?? null;
  }

  getVersion(): number {
    return this.version;
  }

  subscribeAll(listener: StoreVersionListener): () => void {
    this.versionListeners.add(listener);
    return () => {
      this.versionListeners.delete(listener);
    };
  }

  subscribe(sessionId: string, listener: TerminalStoreListener): () => void {
    const listeners = this.listenersBySession.get(sessionId) ?? new Set<TerminalStoreListener>();
    listeners.add(listener);
    this.listenersBySession.set(sessionId, listeners);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listenersBySession.delete(sessionId);
      }
    };
  }

  subscribeExit(listener: TerminalExitListener): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  getOrCreateRenderer(sessionId: string, factory: () => TerminalRenderer): TerminalRenderer {
    const existing = this.renderers.get(sessionId);
    if (existing) return existing;

    const record = this.getRecord(sessionId);
    const renderer = factory();
    this.renderers.set(sessionId, renderer);
    renderer.terminal.onTitleChange((title) => {
      if (this.renderers.get(sessionId) !== renderer || record.rawShellTitle === title) return;
      record.rawShellTitle = title;
      this.emitVersionChanged();
    });
    if (record.replayBuffer || record.clearOffsets.length) {
      renderer.replaceOutput(record.replayBuffer ?? "", record.clearOffsets);
    }
    return renderer;
  }

  unmount(sessionId: string, renderer: TerminalRenderer, alternateScreen: boolean): void {
    if (this.renderers.get(sessionId) === renderer) {
      this.renderers.delete(sessionId);
      this.preserveAlternateScreen(sessionId, alternateScreen);
      this.hide(sessionId);
    }
    renderer.dispose();
  }

  register(sessionId: string, listener: TerminalRegistration): () => void {
    this.registrations.set(sessionId, listener);
    const record = this.getRecord(sessionId);
    if (record.attached) listener.onAttach?.(record.snapshot.cwd, record.snapshot.shell);
    this.flushPendingWrites(sessionId, record);
    return () => {
      if (this.registrations.get(sessionId) === listener) this.registrations.delete(sessionId);
    };
  }

  clearSession(sessionId: string): void {
    const renderer = this.renderers.get(sessionId);
    const record = this.records.get(sessionId);
    if (!renderer || !record) return;
    const offset = record.replayBuffer?.length ?? 0;
    if (record.clearOffsets.at(-1) !== offset) {
      record.clearOffsets = [...record.clearOffsets, offset];
    }
    renderer.clear();
  }

  private preserveAlternateScreen(sessionId: string, active: boolean): void {
    const record = this.records.get(sessionId);
    if (!record) return;
    record.screenMode = {
      ...record.screenMode,
      alternate: active ? (record.screenMode.alternate ?? 1049) : null,
    };
  }

  getPreservedAlternateScreenMode(sessionId: string): AlternateScreenMode | null {
    return this.records.get(sessionId)?.screenMode.alternate ?? null;
  }

  recordUserInteraction(sessionId: string): void {
    const record = this.records.get(sessionId);
    if (!record || record.interacted) return;
    record.interacted = true;
    this.emitVersionChanged();
  }

  async createOrAttach(input: TerminalCreateRequest): Promise<TerminalViewLeaseResult | null> {
    return await this.requestLease(
      input.sessionId,
      (viewRequestId) => invokePlainCommand(createTerminalCommand, { ...input, viewRequestId }),
      {
        conversationId: input.conversationId ?? null,
        projectSessionId: input.projectSessionId ?? null,
        cwd: input.cwd ?? null,
        ...(input.title !== undefined ? { title: input.title } : {}),
        backendKind: input.backendKind ?? "local",
      },
    );
  }

  async attach(input: TerminalAttachRequest): Promise<TerminalViewLeaseResult | null> {
    return await this.requestLease(
      input.sessionId,
      (viewRequestId) =>
        invokeRendererControl("terminal-acquire-view", { ...input, viewRequestId }),
      {
        conversationId: input.conversationId ?? null,
        projectSessionId: input.projectSessionId ?? null,
        cwd: input.cwd ?? null,
      },
    );
  }

  async takeOver(input: TerminalTakeOverViewRequest): Promise<TerminalViewLeaseResult | null> {
    return await this.requestLease(input.sessionId, (viewRequestId) =>
      invokeRendererControl("terminal-take-over-view", { ...input, viewRequestId }),
    );
  }

  async runAction(input: TerminalRunActionRequest): Promise<void> {
    this.ensureEventSubscriptions();
    const record = this.getRecord(input.sessionId);
    const viewRequestId = this.beginViewRequest(record);
    record.rawShellTitle = null;
    record.screenMode = { alternate: null };
    record.interacted = true;
    this.mergeSnapshot(input.sessionId, {
      conversationId: input.conversationId ?? null,
      projectSessionId: input.projectSessionId ?? null,
      cwd: input.cwd ?? null,
      title: input.title ?? null,
    });

    if (!hasApi()) return;
    await this.sequenceControl(input.sessionId, () =>
      invokePlainCommand(runTerminalActionCommand, { ...input, viewRequestId }),
    );
  }

  fetchSnapshot(sessionId: string): Promise<TerminalSessionSnapshot | null> {
    this.ensureEventSubscriptions();
    if (!hasApi()) return Promise.resolve(null);
    return invokeRendererQuery("terminal-session:snapshot", sessionId);
  }

  write(sessionId: string, data: string, source: TerminalWriteSource): void {
    const record = this.records.get(sessionId);
    if (!record || record.error !== null) return;
    if (source === "user") this.recordUserInteraction(sessionId);
    if (!record.attached || !this.registrations.has(sessionId)) {
      record.pendingWrites.push(data);
      return;
    }

    if (!hasApi()) return;
    void invokeRendererControl(
      "terminal-write",
      sessionId,
      data,
      record.viewRequestId ?? undefined,
    );
  }

  resize(sessionId: string, size: TerminalSize, repaint = false): void {
    const record = this.records.get(sessionId);
    if (!record?.attached || record.error !== null || !hasApi()) return;
    const cols = Math.max(2, Math.floor(size.cols));
    const rows = Math.max(1, Math.floor(size.rows));
    const previous = record.lastResize;
    if (!repaint && previous?.cols === cols && previous.rows === rows) return;

    record.lastResize = { cols, rows };
    void invokeRendererControl(
      "terminal-resize",
      sessionId,
      { cols, rows },
      repaint,
      record.viewRequestId ?? undefined,
    );
  }

  /** A temporarily hidden surface keeps its local replay and clear markers. */
  hide(sessionId: string): void {
    const record = this.records.get(sessionId);
    if (!record || record.viewRequestId === null) return;
    record.viewRequestId = null;
    record.leaseGeneration = null;
    record.pendingWrites.length = 0;
    record.lastResize = null;
    record.error = null;
    record.leaseConflict = null;
    if (record.attached) record.snapshot = { ...record.snapshot, viewLease: null };
    this.detachRecord(sessionId, record);
    if (hasApi()) {
      void this.sequenceControl(sessionId, () =>
        invokeRendererControl("terminal-release-view", sessionId),
      ).catch(() => {});
    }
    this.emitVersionChanged();
  }

  /** A closed surface can only come back through a new lease and canonical replay. */
  close(sessionId: string): void {
    if (!this.records.has(sessionId)) return;
    this.hide(sessionId);
    this.deleteSession(sessionId);
    this.emitVersionChanged();
  }

  kill(sessionId: string): void {
    if (!hasApi()) return;
    const record = this.records.get(sessionId);
    const isCurrent = () => this.records.get(sessionId) === record;
    void this.sequenceControl(sessionId, () =>
      invokePlainCommand(killTerminalCommand, sessionId),
    ).then(
      () => {
        // An exit event can retire the record before the command acknowledges completion.
        if (!record || !isCurrent()) return;
        this.deleteSession(sessionId);
        this.emitVersionChanged();
      },
      (reason: unknown) => {
        if (!record || !isCurrent()) return;
        this.handleError({
          sessionId,
          viewRequestId: record.viewRequestId ?? undefined,
          message:
            reason instanceof Error
              ? reason.message
              : getIntl().formatMessage({
                  id: "lib.terminalSessionStore.killFailed",
                  defaultMessage: "Failed to kill terminal.",
                }),
        });
      },
    );
  }

  resolveTitle(
    sessionId: string,
    fallbackTitle: string | null | undefined,
    index: number,
    intl: IntlShape = getIntl(),
  ): string {
    const record = this.records.get(sessionId);
    const cwd = record?.snapshot.cwd ?? null;
    const fixedTitle = record?.fixedTitle?.trim();
    if (fixedTitle) return fixedTitle;
    const shellTitle =
      record?.rawShellTitle == null ? null : deriveTitle(record.rawShellTitle, cwd);
    if (shellTitle) return shellTitle;

    const cwdTitle = getPathBasename(cwd);
    if (cwdTitle) return cwdTitle;

    const fallback = fallbackTitle?.trim();
    if (fallback && fallback !== "Terminal") return fallback;
    return intl.formatMessage(
      { id: "lib.terminalSessionStore.numberedTitle", defaultMessage: "Terminal {index}" },
      { index },
    );
  }

  private getRecord(sessionId: string): RendererTerminalRecord {
    const existing = this.records.get(sessionId);
    if (existing) return existing;

    const record: RendererTerminalRecord = {
      snapshot: createEmptySnapshot(sessionId),
      attached: false,
      viewRequestId: null,
      leaseGeneration: null,
      runtimeGeneration: null,
      replayBuffer: null,
      clearOffsets: [],
      screenMode: { alternate: null },
      interacted: false,
      fixedTitle: null,
      rawShellTitle: null,
      error: null,
      pendingWrites: [],
      lastResize: null,
      leaseConflict: null,
    };
    this.records.set(sessionId, record);
    return record;
  }

  private beginViewRequest(record: RendererTerminalRecord): string {
    return (record.viewRequestId = crypto.randomUUID());
  }

  private sequenceControl<A>(sessionId: string, run: () => Promise<A>): Promise<A> {
    const previous = this.pendingControls.get(sessionId);
    const result = previous ? previous.then(run, run) : run();
    this.pendingControls.set(sessionId, result);
    const cleanup = () => {
      if (this.pendingControls.get(sessionId) === result) this.pendingControls.delete(sessionId);
    };
    void result.then(cleanup, cleanup);
    return result;
  }

  private async requestLease(
    sessionId: string,
    request: (viewRequestId: string) => Promise<TerminalViewLeaseResult>,
    metadata?: Partial<TerminalSessionSnapshot>,
  ): Promise<TerminalViewLeaseResult | null> {
    this.ensureEventSubscriptions();
    const record = this.getRecord(sessionId);
    const viewRequestId = this.beginViewRequest(record);
    if (metadata) this.mergeSnapshot(sessionId, metadata);
    if (!hasApi()) return null;

    const isCurrent = () =>
      this.records.get(sessionId) === record && record.viewRequestId === viewRequestId;
    try {
      const result = await this.sequenceControl(sessionId, () => request(viewRequestId));
      if (isCurrent()) this.applyLeaseResult(sessionId, record, result, viewRequestId);
      return result;
    } catch (reason) {
      if (isCurrent()) {
        this.handleError({
          sessionId,
          viewRequestId,
          message:
            reason instanceof Error
              ? reason.message
              : getIntl().formatMessage({
                  id: "lib.terminalSessionStore.attachFailed",
                  defaultMessage: "Failed to attach terminal.",
                }),
        });
      }
      return null;
    }
  }

  private mergeSnapshot(sessionId: string, partial: Partial<TerminalSessionSnapshot>): void {
    const record = this.getRecord(sessionId);
    this.updateSnapshot(record, partial);
    this.emitVersionChanged();
  }

  private updateSnapshot(
    record: RendererTerminalRecord,
    partial: Partial<TerminalSessionSnapshot>,
  ): void {
    if (partial.title !== undefined) record.fixedTitle = partial.title;
    record.snapshot = { ...record.snapshot, ...partial };
  }

  private updateLeaseSnapshot(
    record: RendererTerminalRecord,
    snapshot: TerminalSessionSnapshot,
  ): void {
    // Lease metadata includes the process output snapshot. Only PTY events can seed a live renderer.
    this.updateSnapshot(record, {
      ...snapshot,
      buffer: record.replayBuffer ?? snapshot.buffer,
      truncated: record.replayBuffer === null ? snapshot.truncated : record.snapshot.truncated,
    });
  }

  private handleData({ sessionId, generation, data }: TerminalDataEvent): void {
    const record = this.records.get(sessionId);
    if (!record || record.leaseGeneration !== generation) return;
    record.screenMode = advanceTerminalScreenMode(record.screenMode, data);
    const previous = record.replayBuffer ?? "";
    const next = appendBoundedBuffer(previous, data);
    const shift = next.buffer.length - previous.length - data.length;
    if (shift !== 0 && record.clearOffsets.length) {
      record.clearOffsets = record.clearOffsets
        .map((offset) => offset + shift)
        .filter((offset) => offset >= 0);
    }
    const output =
      record.snapshot.buffer === previous
        ? next
        : appendBoundedBuffer(record.snapshot.buffer, data);
    record.replayBuffer = next.buffer;
    record.snapshot = { ...record.snapshot, ...output };
    this.renderers.get(sessionId)?.write(data);
    this.emitSession(sessionId, { type: "data", sessionId, data });
  }

  private handleInitLog({
    sessionId,
    data,
    snapshot,
    screenMode,
    initialAlternateMode,
    runtimeGeneration,
    viewRequestId,
  }: TerminalInitLogEvent): void {
    const record = this.records.get(sessionId);
    const generation = snapshot.viewLease?.generation;
    if (!record || record.viewRequestId !== viewRequestId || generation === undefined) return;
    if ((record.snapshot.viewLease?.generation ?? 0) > generation) return;
    record.leaseGeneration = generation;
    record.runtimeGeneration = runtimeGeneration;
    record.screenMode = screenMode;
    const output = appendBoundedBuffer("", data);
    if (output.buffer !== (record.replayBuffer ?? "")) record.clearOffsets = [];
    record.replayBuffer = output.buffer;
    record.error = null;
    this.updateSnapshot(record, {
      ...snapshot,
      ...output,
      truncated: output.truncated || snapshot.truncated,
    });
    const clippedPrefix = data.length - output.buffer.length;
    const clearOffsets =
      clippedPrefix === 0
        ? record.clearOffsets
        : record.clearOffsets.map((offset) => offset + clippedPrefix);
    this.renderers.get(sessionId)?.replaceOutput(data, clearOffsets, initialAlternateMode);
    this.emitSession(sessionId, { type: "init-log", sessionId, data, snapshot: record.snapshot });
    this.emitVersionChanged();
  }

  private handleAttached({ sessionId, snapshot, viewRequestId }: TerminalAttachedEvent): void {
    const record = this.records.get(sessionId);
    const generation = snapshot.viewLease?.generation;
    if (
      !record ||
      generation === undefined ||
      record.viewRequestId !== viewRequestId ||
      record.leaseGeneration !== generation
    )
      return;
    this.updateLeaseSnapshot(record, snapshot);
    this.attachRecord(sessionId, record);
    this.emitSession(sessionId, { type: "attached", sessionId, snapshot: record.snapshot });
    this.emitSession(sessionId, {
      type: "lease-acquired",
      sessionId,
      generation,
    });
    this.emitVersionChanged();
  }

  private attachRecord(sessionId: string, record: RendererTerminalRecord): void {
    const wasAttached = record.attached;
    record.attached = true;
    record.error = null;
    record.leaseConflict = null;
    if (!wasAttached) {
      this.registrations.get(sessionId)?.onAttach?.(record.snapshot.cwd, record.snapshot.shell);
    }
    this.flushPendingWrites(sessionId, record);
  }

  private detachRecord(sessionId: string, record: RendererTerminalRecord): void {
    if (!record.attached) return;
    record.attached = false;
    this.registrations.get(sessionId)?.onDetach?.();
  }

  private handleError({ sessionId, message, viewRequestId }: TerminalErrorEvent): void {
    const record = this.records.get(sessionId);
    if (!record || record.viewRequestId !== viewRequestId) return;
    record.error = message;
    record.pendingWrites.length = 0;
    this.detachRecord(sessionId, record);
    this.emitSession(sessionId, { type: "error", sessionId, message });
    this.emitVersionChanged();
  }

  private handleExit(payload: TerminalExitEvent): void {
    const { sessionId, exitCode, reason, runtimeGeneration } = payload;
    if (this.records.get(sessionId)?.runtimeGeneration !== runtimeGeneration) return;
    this.emitSession(sessionId, { type: "exit", sessionId, exitCode, reason });
    this.deleteSession(sessionId);
    this.emitExit(payload);
    this.emitVersionChanged();
  }

  private deleteSession(sessionId: string): void {
    const record = this.records.get(sessionId);
    if (record) this.detachRecord(sessionId, record);
    const renderer = this.renderers.get(sessionId);
    if (renderer) {
      this.renderers.delete(sessionId);
      // A mounted view still owns its cleanup, including xterm listener teardown.
      if (!this.registrations.has(sessionId)) renderer.dispose();
    }
    this.records.delete(sessionId);
  }

  private handleLeaseRevoked({
    sessionId,
    ownerWindowSessionId,
    generation,
    previousGeneration,
  }: TerminalViewLeaseRevokedEvent): void {
    const record = this.records.get(sessionId);
    if (!record || record.leaseGeneration !== previousGeneration) return;
    record.snapshot = {
      ...record.snapshot,
      viewLease: {
        windowSessionId: ownerWindowSessionId,
        generation,
        size: record.snapshot.viewLease?.size ?? { cols: 80, rows: 24 },
      },
    };
    this.setConflict(sessionId, record, generation, ownerWindowSessionId);
  }

  private setConflict(
    sessionId: string,
    record: RendererTerminalRecord,
    generation: number,
    ownerWindowSessionId: string,
  ): void {
    this.detachRecord(sessionId, record);
    record.error = null;
    record.lastResize = null;
    record.leaseGeneration = null;
    record.leaseConflict = { generation, ownerWindowSessionId };
    this.emitSession(sessionId, {
      type: "lease-conflict",
      sessionId,
      generation,
      ownerWindowSessionId,
    });
    this.emitVersionChanged();
  }

  private applyLeaseResult(
    sessionId: string,
    record: RendererTerminalRecord,
    result: TerminalViewLeaseResult,
    viewRequestId: string,
  ): void {
    if (result.status === "not_found") {
      this.handleError({
        sessionId,
        viewRequestId,
        message: getIntl().formatMessage({
          id: "lib.terminalSessionStore.missingSession",
          defaultMessage: "Terminal session does not exist.",
        }),
      });
      return;
    }
    if ((record.snapshot.viewLease?.generation ?? 0) > result.generation) return;
    if (result.status === "conflict" || result.status === "stale") {
      this.updateLeaseSnapshot(record, result.snapshot);
      record.runtimeGeneration = result.runtimeGeneration;
      this.setConflict(sessionId, record, result.generation, result.ownerWindowSessionId);
    }
  }

  private flushPendingWrites(sessionId: string, record: RendererTerminalRecord): void {
    if (!hasApi() || !record.attached || !this.registrations.has(sessionId)) return;

    for (const data of record.pendingWrites.splice(0)) {
      void invokeRendererControl(
        "terminal-write",
        sessionId,
        data,
        record.viewRequestId ?? undefined,
      );
    }
  }

  private emitSession(sessionId: string, event: TerminalStoreEvent): void {
    const listeners = this.listenersBySession.get(sessionId);
    if (!listeners) return;

    for (const listener of listeners) {
      listener(event);
    }
  }

  private emitExit(event: { sessionId: string; exitCode: number | null }): void {
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }

  private emitVersionChanged(): void {
    this.version += 1;
    for (const listener of this.versionListeners) {
      listener();
    }
  }
}

export const terminalSessionStore = new TerminalSessionStore();

export function isTerminalRuntimeAvailable(): boolean {
  return hasApi();
}

export function useTerminalSessionStoreVersion(): number {
  return useSyncExternalStore(
    (listener) => terminalSessionStore.subscribeAll(listener),
    () => terminalSessionStore.getVersion(),
    () => 0,
  );
}
