import { afterEach, beforeEach, describe, expect, test, vi, it } from "vite-plus/test";
import { TERMINAL_RENDERER_BUFFER_LIMIT, TerminalSessionStore } from "./terminal-session-store";
import type { TerminalRenderer } from "./terminal-renderer";
import type {
  TerminalAttachedEvent,
  TerminalDataEvent,
  TerminalInitLogEvent,
  TerminalViewLeaseResult,
  TerminalSessionSnapshot,
} from "../../shared/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  DEFAULT_TERMINAL_SHELL_SETTINGS,
  type TerminalShellSettings,
} from "../../shared/terminal-shell-settings";
import { installWindowApi } from "../test/browser-globals";
import {
  resetTerminalShellSettingsOwnersForTests,
  useTerminalShellSettings,
} from "./terminal-shell-settings";
import { resolveTerminalTypography, sameTerminalTypography } from "./terminal-typography";
import { createWriter, patchWrappedErase } from "./terminal-writer";

describe("terminal session store", () => {
  const originalApi = window.api;

  function makeSnapshot(
    input: Partial<TerminalSessionSnapshot> & { sessionId: string },
  ): TerminalSessionSnapshot {
    return {
      sessionId: input.sessionId,
      conversationId: input.conversationId ?? null,
      projectSessionId: input.projectSessionId ?? null,
      osPid: input.osPid ?? null,
      cpuPercent: input.cpuPercent ?? null,
      rssKb: input.rssKb ?? null,
      childProcessCount: input.childProcessCount ?? null,
      processMetricsSampledAtMs: input.processMetricsSampledAtMs ?? null,
      cwd: input.cwd ?? null,
      shell: input.shell ?? "/bin/zsh",
      title: input.title ?? null,
      backendKind: input.backendKind ?? "local",
      buffer: input.buffer ?? "",
      truncated: input.truncated ?? false,
      exited: input.exited ?? false,
      exitCode: input.exitCode ?? null,
      viewLease: input.viewLease ?? null,
    };
  }

  const size = { cols: 80, rows: 24 };

  function installTerminalApiMock(
    leaseResult?: (channel: string, sessionId: string) => TerminalViewLeaseResult,
  ) {
    const listeners: Record<string, (payload: unknown) => void> = {};
    const calls: [string, ...unknown[]][] = [];
    const requests = new Map<string, string>();
    let nextGeneration = 0;
    const grantEvents = (event: TerminalInitLogEvent) => {
      listeners["terminal-init-log"]?.(event);
      listeners["terminal-attached"]?.({
        sessionId: event.sessionId,
        viewRequestId: event.viewRequestId,
        snapshot: event.snapshot,
      } satisfies TerminalAttachedEvent);
    };
    window.api = {
      invoke: async (channel: string, ...args: unknown[]) => {
        calls.push([channel, ...args]);
        if (
          channel !== "terminal-create" &&
          channel !== "terminal-acquire-view" &&
          channel !== "terminal-take-over-view"
        )
          return undefined;
        const { sessionId, cwd, viewRequestId } = args[0] as {
          sessionId: string;
          cwd?: string;
          viewRequestId: string;
        };
        requests.set(sessionId, viewRequestId);
        const generation = ++nextGeneration;
        const result = leaseResult?.(channel, sessionId) ?? {
          status: "acquired",
          generation,
          snapshot: makeSnapshot({
            sessionId,
            cwd,
            viewLease: { windowSessionId: "window", generation, size },
          }),
        };
        if (result.status === "acquired" || result.status === "already_owned") {
          grantEvents({
            sessionId,
            viewRequestId,
            runtimeGeneration: generation,
            initialAlternateMode: null,
            screenMode: { alternate: null },
            data: result.snapshot.buffer,
            snapshot: result.snapshot,
          });
        }
        return result;
      },
      on: (event: string, callback: (...args: unknown[]) => void) => {
        listeners[event] = (payload: unknown) => callback(payload);
        return () => {
          delete listeners[event];
        };
      },
    };
    return { calls, listeners, grantEvents, requests };
  }

  async function attach(store: TerminalSessionStore, sessionId: string, cwd = "/repo") {
    const result = await store.createOrAttach({ sessionId, size, cwd });
    if (!result || (result.status !== "acquired" && result.status !== "already_owned"))
      throw new Error("Expected a terminal lease");
    return result.generation;
  }

  function makeRenderer() {
    let onTitle: ((value: string) => void) | undefined;
    const replaceOutput = vi.fn();
    const dispose = vi.fn();
    const renderer = {
      terminal: {
        onTitleChange: (listener: (value: string) => void) => {
          onTitle = listener;
        },
      },
      replaceOutput,
      write: vi.fn(),
      clear: vi.fn(),
      dispose,
    } as unknown as TerminalRenderer;
    return { renderer, replaceOutput, dispose, title: (value: string) => onTitle?.(value) };
  }

  describe("TerminalSessionStore", () => {
    beforeEach(() => {
      window.api = originalApi;
    });

    afterEach(() => {
      window.api = originalApi;
    });

    test("queues writes until the terminal is attached and registered", async () => {
      const { calls } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const attaching = attach(store, "terminal");
      store.write("terminal", "pwd\r", "user");
      await attaching;
      expect(calls.map(([channel]) => channel)).toEqual(["terminal-create"]);

      const onAttach = vi.fn();
      store.register("terminal", { onAttach });
      expect(onAttach).toHaveBeenCalledWith("/repo", "/bin/zsh");
      expect(calls.at(-1)?.slice(0, 3)).toEqual(["terminal-write", "terminal", "pwd\r"]);
    });

    test("bounds replay and preserves its clear markers during a temporary hide", async () => {
      const { listeners } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const sessionId = "retained";
      const generation = await attach(store, sessionId);
      const before = makeRenderer();
      store.getOrCreateRenderer(sessionId, () => before.renderer);
      const emit = (data: string) =>
        listeners["terminal-data"]?.({ sessionId, generation, data } satisfies TerminalDataEvent);

      let versionEvents = 0;
      const unsubscribe = store.subscribeAll(() => (versionEvents += 1));
      emit("evicted");
      store.clearSession(sessionId);
      emit("0123456789");
      store.clearSession(sessionId);
      const tail = "x".repeat(TERMINAL_RENDERER_BUFFER_LIMIT - 5);
      emit(tail);
      expect(versionEvents).toBe(0);
      unsubscribe();

      store.unmount(sessionId, before.renderer, false);
      emit("delayed");
      expect(store.getSnapshot(sessionId).truncated).toBe(true);
      expect(store.getSnapshot(sessionId).buffer).toBe("56789" + tail);
      const after = makeRenderer();
      store.getOrCreateRenderer(sessionId, () => after.renderer);
      expect(after.replaceOutput).toHaveBeenCalledWith("56789" + tail, [5]);
    });

    test("drops closed records and settled releases across distinct terminal IDs", async () => {
      const { calls, listeners, grantEvents, requests } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const baseline = [store["records"].size, store["pendingControls"].size];
      const ids = Array.from({ length: 64 }, (_, i) => `terminal-${i}`);
      for (const sessionId of ids) {
        const generation = await attach(store, sessionId);
        const snapshot = store.getSnapshot(sessionId);
        listeners["terminal-data"]?.({ sessionId, generation, data: "replay".repeat(3_000) });
        store.hide(sessionId);
        store.close(sessionId);
        store.close(sessionId);
        grantEvents({
          sessionId,
          viewRequestId: requests.get(sessionId),
          runtimeGeneration: generation,
          initialAlternateMode: null,
          screenMode: { alternate: null },
          data: "late replay",
          snapshot,
        });
        listeners["terminal-data"]?.({ sessionId, generation, data: "late output" });
        listeners["terminal-exit"]?.({
          sessionId,
          runtimeGeneration: generation,
          reason: "exited",
          exitCode: 0,
        });
      }
      expect(calls.filter(([channel]) => channel === "terminal-release-view")).toHaveLength(
        ids.length,
      );
      await expect
        .poll(() => [store["records"].size, store["pendingControls"].size])
        .toEqual(baseline);
    });

    test("reopens the same ID from canonical replay and ignores events from the retired lease", async () => {
      const sessionId = "reopened";
      let canonical = "";
      let generation = 0;
      const { listeners, grantEvents, requests } = installTerminalApiMock(() => {
        generation++;
        return {
          status: "acquired",
          generation,
          snapshot: makeSnapshot({
            sessionId,
            buffer: canonical,
            viewLease: { windowSessionId: "window", generation, size },
          }),
        };
      });
      const store = new TerminalSessionStore();
      await attach(store, sessionId);
      const firstSnapshot = store.getSnapshot(sessionId);
      listeners["terminal-data"]?.({ sessionId, generation: 1, data: "old display" });
      store.close(sessionId);

      const reopened = makeRenderer();
      store.getOrCreateRenderer(sessionId, () => reopened.renderer);
      canonical = "now running";
      const attaching = attach(store, sessionId);
      grantEvents({
        sessionId,
        viewRequestId: requests.get(sessionId),
        runtimeGeneration: 1,
        initialAlternateMode: null,
        screenMode: { alternate: null },
        data: "stale replay",
        snapshot: firstSnapshot,
      });
      await attaching;
      listeners["terminal-data"]?.({ sessionId, generation: 1, data: "stale output" });
      listeners["terminal-exit"]?.({
        sessionId,
        runtimeGeneration: 1,
        reason: "exited",
        exitCode: 0,
      });
      expect(reopened.replaceOutput).toHaveBeenCalledExactlyOnceWith(canonical, [], null);
      expect(store.getSnapshot(sessionId).buffer).toBe(canonical);
    });

    test("stops rendering a revoked lease and resumes after explicit takeover", async () => {
      const sessionId = "conflict";
      const other = "other-window";
      const lost = makeSnapshot({
        sessionId,
        buffer: "still running",
        viewLease: { windowSessionId: other, generation: 4, size },
      });
      const { listeners } = installTerminalApiMock((channel) =>
        channel === "terminal-acquire-view"
          ? {
              status: "conflict",
              generation: 4,
              runtimeGeneration: 1,
              ownerWindowSessionId: other,
              snapshot: lost,
            }
          : {
              status: "acquired",
              generation: 5,
              snapshot: { ...lost, viewLease: { windowSessionId: "local", generation: 5, size } },
            },
      );
      const store = new TerminalSessionStore();
      await store.attach({ sessionId, size });
      expect(store.getLeaseConflict(sessionId)).toEqual({
        generation: 4,
        ownerWindowSessionId: other,
      });
      await store.takeOver({ sessionId, size, expectedGeneration: 4 });
      expect(store.getLeaseConflict(sessionId)).toBeNull();
      listeners["terminal-data"]?.({ sessionId, generation: 5, data: " here" });
      listeners["terminal-view-lease-revoked"]?.({
        sessionId,
        generation: 6,
        previousGeneration: 5,
        ownerWindowSessionId: other,
      });
      listeners["terminal-data"]?.({ sessionId, generation: 5, data: " stale" });
      expect(store.getSnapshot(sessionId).buffer).toBe("still running here");
      expect(store.getLeaseConflict(sessionId)?.generation).toBe(6);
    });

    test("restores filtered replay with the canonical alternate mode and follows split exits", async () => {
      const sessionId = "alternate";
      const { listeners, grantEvents, requests } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const mounted = makeRenderer();
      store.getOrCreateRenderer(sessionId, () => mounted.renderer);
      const generation = await attach(store, sessionId);
      grantEvents({
        sessionId,
        viewRequestId: requests.get(sessionId),
        runtimeGeneration: 1,
        snapshot: { ...store.getSnapshot(sessionId), buffer: "\x1b[6nraw" },
        data: "raw",
        initialAlternateMode: 1049,
        screenMode: { alternate: 1049 },
      });
      expect(mounted.replaceOutput).toHaveBeenLastCalledWith("raw", [], 1049);
      expect(store.getPreservedAlternateScreenMode(sessionId)).toBe(1049);
      const emit = (data: string) => listeners["terminal-data"]?.({ sessionId, generation, data });
      emit("\x1b[?104");
      emit("9l");
      expect(store.getPreservedAlternateScreenMode(sessionId)).toBeNull();
      emit("\x1b[?");
      emit("25;47h");
      expect(store.getPreservedAlternateScreenMode(sessionId)).toBe(47);
      emit("\x1b");
      emit("c");
      expect(store.getPreservedAlternateScreenMode(sessionId)).toBeNull();
    });

    test("derives a shell title from its cwd and gives a fixed title priority", async () => {
      const sessionId = "title";
      let fixedTitle: string | null = null;
      let generation = 0;
      installTerminalApiMock(() => ({
        status: "acquired",
        generation: ++generation,
        snapshot: makeSnapshot({
          sessionId,
          title: fixedTitle,
          cwd: "/work/repo",
          viewLease: { windowSessionId: "window", generation, size },
        }),
      }));
      const store = new TerminalSessionStore();
      const { renderer, title } = makeRenderer();
      store.getOrCreateRenderer(sessionId, () => renderer);
      await attach(store, sessionId);
      expect(store.resolveTitle(sessionId, "Terminal", 1)).toBe("repo");
      title(" \x07repo — vim\x7f ");
      expect(store.resolveTitle(sessionId, "Terminal", 1)).toBe("vim");
      fixedTitle = "Build";
      await attach(store, sessionId);
      expect(store.resolveTitle(sessionId, "Terminal", 1)).toBe("Build");
    });

    test("deduplicates fitted dimensions and forwards a same-size repaint", async () => {
      const { calls } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const sessionId = "resize";
      const size = { cols: 90, rows: 25 };
      store.resize(sessionId, size);
      await attach(store, sessionId);
      store.resize(sessionId, size);
      store.resize(sessionId, size);
      store.resize(sessionId, size, true);
      expect(
        calls.filter(([channel]) => channel === "terminal-resize").map((call) => call.slice(0, 4)),
      ).toEqual([
        ["terminal-resize", sessionId, size, false],
        ["terminal-resize", sessionId, size, true],
      ]);
    });

    test("notifies exit subscribers for a hidden terminal and removes its replay", async () => {
      const { listeners } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const sessionId = "exits";
      const generation = await attach(store, sessionId);
      const onExit = vi.fn();
      store.subscribeExit(onExit);
      store.hide(sessionId);
      listeners["terminal-exit"]?.({
        sessionId,
        runtimeGeneration: generation,
        reason: "exited",
        exitCode: 0,
      });
      expect(onExit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId, exitCode: 0 }),
      );
      expect(store.resolveTitle(sessionId, "Terminal", 5)).toBe("Terminal 5");
    });

    test("uses the destructive command to kill a terminal and release its replay", async () => {
      const { calls, listeners } = installTerminalApiMock();
      const store = new TerminalSessionStore();
      const sessionId = "kill";
      const generation = await attach(store, sessionId);
      listeners["terminal-data"]?.({ sessionId, generation, data: "prompt" });
      store.kill(sessionId);
      await expect.poll(() => store.getSnapshot(sessionId).buffer).toBe("");
      expect(calls.at(-1)).toEqual(["terminal-kill", sessionId]);
    });
  });
});

describe("terminal shell settings", () => {
  let saved: TerminalShellSettings;
  const clients: QueryClient[] = [];
  const listeners = new Set<(settings: TerminalShellSettings) => void>();
  const invoke = vi.fn(async (channel: string, input?: TerminalShellSettings) => {
    if (channel === "settings:terminal-shell:get") return saved;
    if (channel !== "settings:terminal-shell:update" || !input) throw new Error(channel);
    saved = input;
    for (const listener of listeners) listener(saved);
    return saved;
  });
  beforeEach(() => {
    saved = { ...DEFAULT_TERMINAL_SHELL_SETTINGS };
    invoke.mockClear();
    resetTerminalShellSettingsOwnersForTests();
    installWindowApi({
      invoke,
      on: (channel: string, callback: (settings: TerminalShellSettings) => void) => {
        if (channel !== "terminal-shell-settings-changed") return () => {};
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    });
  });
  afterEach(() => {
    cleanup();
    for (const client of clients.splice(0)) client.clear();
    expect(listeners.size).toBe(0);
  });
  function mount() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    return renderHook(useTerminalShellSettings, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
  }
  it("synchronizes shell preference changes across independent windows", async () => {
    const first = mount();
    const second = mount();
    await waitFor(() => {
      expect(first.result.current.isLoading).toBe(false);
      expect(second.result.current.isLoading).toBe(false);
    });
    await act(async () => {
      await first.result.current.updateSettings({ windowsShell: "git-bash" });
    });
    await waitFor(() =>
      expect(second.result.current.settings).toEqual({ windowsShell: "git-bash" }),
    );
    expect(first.result.current.settings).toEqual({ windowsShell: "git-bash" });
    await act(async () => {
      saved = { windowsShell: "cmd" };
      // Delayed notification payloads are invalidations, not authoritative values.
      for (const listener of listeners) listener({ windowsShell: "git-bash" });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(first.result.current.settings).toEqual({ windowsShell: "cmd" });
      expect(second.result.current.settings).toEqual({ windowsShell: "cmd" });
    });
  });
});

describe("terminal typography", () => {
  afterEach(() => document.body.replaceChildren());

  describe("terminal-typography", () => {
    test("normalizes configured font families for xterm canvas metrics", () => {
      const host = document.createElement("div");
      host.style.setProperty("--font-mono", "Monaco");
      host.style.setProperty("--font-code-size", "15.5px");
      document.body.appendChild(host);

      const typography = resolveTerminalTypography(host);

      expect(typography.fontFamily).toBe('Monaco, "Symbols Nerd Font Mono", monospace');
      expect(typography.fontSize).toBe(15.5);
    });

    test("does not pass unresolved CSS variables to xterm", () => {
      const host = document.createElement("div");
      host.style.setProperty("--font-mono", "var(--font-code-family, monospace)");
      document.body.appendChild(host);

      const typography = resolveTerminalTypography(host);

      expect(typography.fontFamily.includes("var(")).toBe(false);
      expect(typography.fontFamily.includes("monospace")).toBe(true);
    });

    test("does not confuse ui-monospace with the generic monospace fallback", () => {
      const host = document.createElement("div");
      host.style.setProperty("--font-mono", "ui-monospace");
      document.body.appendChild(host);

      const typography = resolveTerminalTypography(host);

      expect(typography.fontFamily).toBe('ui-monospace, "Symbols Nerd Font Mono", monospace');
    });

    test("falls back when CSS token resolution is unavailable", () => {
      const host = document.createElement("div");
      document.body.appendChild(host);

      const typography = resolveTerminalTypography(host);

      expect(typography.fontFamily.length > 0).toBe(true);
      expect(typography.fontSize).toBe(12);
    });

    test("compares terminal typography snapshots", () => {
      expect(
        sameTerminalTypography(
          { fontFamily: "Menlo, monospace", fontSize: 14 },
          { fontFamily: "Menlo, monospace", fontSize: 14 },
        ),
      ).toBe(true);
      expect(
        sameTerminalTypography(
          { fontFamily: "Menlo, monospace", fontSize: 14 },
          { fontFamily: "Monaco, monospace", fontSize: 14 },
        ),
      ).toBe(false);
    });
  });
});

describe("terminal writer", () => {
  const ERASE = "\r\x1b[2K";
  const UP_ERASE = "\x1b[1A" + ERASE;
  const BARRIER = "\x00";

  function createTarget(type: "normal" | "alternate" = "normal") {
    const issued: string[] = [];
    const parsed: string[] = [];
    const pending: (() => void)[] = [];
    const target = {
      buffer: {
        active: {
          type,
          baseY: 7,
          cursorY: 2,
          getLine: (index: number) => ({ isWrapped: index === 9 || index === 8 }),
        },
      },
      write(data: string | Uint8Array, done?: () => void) {
        if (typeof data !== "string") throw new Error("Expected PTY text");
        issued.push(data);
        pending.push(() => {
          parsed.push(data);
          done?.();
        });
      },
      reset() {
        parsed.push("reset");
      },
    };
    return {
      target,
      issued,
      parsed,
      parseNext: () => pending.shift()?.(),
      parseAll: () => {
        while (pending.length) pending.shift()?.();
      },
    };
  }

  afterEach(() => vi.useRealTimers());

  test("repairs wrapped prompt rows in the normal buffer", () => {
    expect(patchWrappedErase(createTarget().target, ERASE + "prompt")).toBe(
      ERASE + UP_ERASE.repeat(2) + "prompt",
    );
    expect(patchWrappedErase(createTarget("alternate").target, ERASE + "prompt")).toBe(
      ERASE + "prompt",
    );
  });

  test("joins split erase prefixes and waits for the previous data to parse", () => {
    vi.useFakeTimers();
    const { target, issued, parseNext, parseAll } = createTarget();
    const writer = createWriter(target);

    writer.write("before\r");
    vi.advanceTimersByTime(7);
    writer.write("\x1b[2");
    vi.advanceTimersByTime(7);
    writer.write("Kprompt");

    expect(issued).toEqual(["before", "", BARRIER]);
    parseNext();
    parseNext();
    expect(issued.at(-1)).toBe(BARRIER);
    parseAll();
    expect(issued.at(-1)).toBe(ERASE + UP_ERASE.repeat(2) + "prompt");
  });

  test("writes a trailing possible erase prefix verbatim after eight idle milliseconds", () => {
    vi.useFakeTimers();
    const { target, issued } = createTarget();
    const writer = createWriter(target);

    writer.write("text\r\x1b[");
    vi.advanceTimersByTime(7);
    expect(issued).toEqual(["text"]);
    vi.advanceTimersByTime(1);
    expect(issued).toEqual(["text", "\r\x1b["]);
  });

  test.each([
    ["unit", "z".repeat(1_048_576)],
    ["part", ERASE.repeat(4_096)],
  ])("bypasses prompt repair beyond the %s limit in FIFO order", (_limit, overflow) => {
    const { target, issued, parsed, parseNext, parseAll } = createTarget();
    const writer = createWriter(target);
    writer.write("before" + ERASE + "redraw");
    parseNext();
    writer.write(overflow + "\r");
    writer.flush(() => parsed.push("done"));

    expect(issued).toEqual([BARRIER, "before", ERASE + "redraw" + overflow + "\r", "", BARRIER]);
    parseAll();
    expect(parsed.at(-1)).toBe("done");
  });

  test("supersedes queued writes and flush callbacks while keeping prior parse boundaries", () => {
    const { target, issued, parsed, parseAll } = createTarget();
    const writer = createWriter(target);
    writer.write("already submitted");
    writer.replaceOutput(
      "superseded",
      () => parsed.push("stale ready"),
      () => parsed.push("stale reset"),
    );
    writer.flush(() => parsed.push("stale flush"));
    writer.replaceOutput(
      "replacement\r",
      () => parsed.push("ready"),
      () => parsed.push("replay"),
    );
    writer.flush(() => parsed.push("first flush"));
    writer.flush(() => parsed.push("second flush"));

    expect(issued).toEqual(["already submitted", BARRIER, BARRIER]);
    parseAll();
    expect(parsed).toEqual([
      "already submitted",
      BARRIER,
      BARRIER,
      "reset",
      "replay",
      "replacement",
      "\r",
      "ready",
      BARRIER,
      "first flush",
      BARRIER,
      "second flush",
    ]);
  });

  test("resets behind a parse barrier even when replay exceeds the rewrite budget", () => {
    const { target, issued, parsed, parseAll } = createTarget();
    const writer = createWriter(target);
    const replay = ERASE.repeat(4_096);
    writer.write("before");
    writer.replaceOutput(
      replay,
      () => parsed.push("ready"),
      () => parsed.push("replay"),
    );
    expect(issued).toEqual(["before", BARRIER]);

    parseAll();
    expect(parsed).toEqual(["before", BARRIER, "reset", "replay", replay, "ready"]);
  });
});
