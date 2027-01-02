import { act, fireEvent, waitFor } from "@testing-library/react";
import { renderWithMaitai as render } from "@/test/thread-maitai";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { StrictMode, type ContextType } from "react";
import type {
  createInlineVisualizationRuntime,
  InlineVisualizationRuntime,
  InlineVisualizationSnapshot,
} from "../../../lib/inline-visualization/inline-visualization-runtime";
import { createInlineVisualizationAnnotations } from "../../../lib/inline-visualization/inline-visualization-annotations";
import * as rendererSpace from "../../../lib/renderer-space";
import type { CodexVisualizationReadInput } from "../../../../shared/types";
import { CodexTranscriptReadOwnerContext } from "../normalized-transcript-hooks";
import { ConversationVisualizationContext } from "./inline-visualization-context";
import { LocalConversationInlineVisualization } from "./local-conversation-inline-visualization";
import { applyLocalConversationSearchHighlights } from "./local-conversation-thread-search-dom-marks";
import {
  InlineVisualizationWindowProvider,
  InlineVisualizationSurfaceProvider,
} from "./inline-visualization-window";

type RuntimeInput = Parameters<typeof createInlineVisualizationRuntime>[0];
const boundary = vi.hoisted(() => ({
  create: vi.fn<(input: RuntimeInput) => InlineVisualizationRuntime>(),
  queryPhase: "ready" as "ready" | "loading" | "error" | "missing",
  read: null as CodexVisualizationReadInput | null,
  revision: null as unknown,
}));
vi.mock("../../../lib/inline-visualization/inline-visualization-runtime", () => ({
  createInlineVisualizationRuntime: boundary.create,
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: (options: {
    readonly queryKey: readonly [string, CodexVisualizationReadInput, readonly unknown[]];
  }) => {
    boundary.read = options.queryKey[1];
    boundary.revision = options.queryKey[2];
    return {
      data:
        boundary.queryPhase === "ready"
          ? { contents: "<p>Widget</p>", path: "/owned/widget.html" }
          : boundary.queryPhase === "missing"
            ? { contents: null, path: "/owned/widget.html", reason: "missing" }
            : undefined,
      isError: boundary.queryPhase === "error",
      isSuccess: boundary.queryPhase === "ready",
      refetch: vi.fn(async () => undefined),
    };
  },
}));

const instances: Array<{ input: RuntimeInput; runtime: InlineVisualizationRuntime }> = [];
beforeEach(() => {
  instances.length = 0;
  boundary.queryPhase = "ready";
  boundary.create.mockReset().mockImplementation((input) => {
    const element = document.createElement("div");
    const widgetControl = document.createElement("button");
    widgetControl.textContent = "Widget control";
    element.append(widgetControl);
    input.mountTarget?.append(element);
    const listeners = new Set<() => void>();
    let snapshot: InlineVisualizationSnapshot = {
      status: "ready",
      height: 150,
      fullscreenHeight: null,
      displayMode: "inline",
      error: null,
    };
    const runtime: InlineVisualizationRuntime = {
      element,
      annotations: createInlineVisualizationAnnotations({ allowed: true, globals: () => {} }),
      setActive: vi.fn(),
      getSnapshot: () => snapshot,
      captureImage: vi.fn(async () => new Uint8Array()),
      copyAsImage: vi.fn(async () => {}),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispose: vi.fn(async () => {
        element.remove();
      }),
      setDisplayMode: (requested) => {
        const mode = requested;
        if (mode === snapshot.displayMode) return mode;
        snapshot = { ...snapshot, displayMode: mode };
        listeners.forEach((listener) => listener());
        return mode;
      },
    };
    instances.push({ input, runtime });
    return runtime;
  });
});

function Harness({
  live,
  file = "widget.html",
  sourceThreadId,
  cacheKey,
}: {
  live: boolean;
  file?: string;
  sourceThreadId?: string;
  cacheKey?: string;
}) {
  return (
    <InlineVisualizationWindowProvider>
      <InlineVisualizationSurfaceProvider
        id="test-surface"
        hostId="local"
        threadId="visible-thread"
        active
      >
        <ConversationVisualizationContext.Provider
          value={{
            hostId: "local",
            threadId: "visible-thread",
            turnId: "turn",
            turnEntityKey: "turn",
            markdownStreaming: live,
            readChangedFilePaths: () => [],
          }}
        >
          <LocalConversationInlineVisualization
            file={file}
            sourceThreadId={sourceThreadId}
            cacheKey={cacheKey}
          />
        </ConversationVisualizationContext.Provider>
      </InlineVisualizationSurfaceProvider>
    </InlineVisualizationWindowProvider>
  );
}

function installPopoverFor(frame: HTMLElement) {
  let open = false;
  const matches = frame.matches.bind(frame);
  frame.showPopover = () => {
    open = true;
    frame.style.display = "flex";
  };
  frame.hidePopover = () => {
    open = false;
    frame.style.display = "";
  };
  Object.defineProperty(frame, "matches", {
    value: (selector: string) => (selector === ":popover-open" ? open : matches(selector)),
  });
}

describe("inline visualization preview presentation", () => {
  test("StrictMode replay reacquires the window lifetime and true unmount retires every live frame", async () => {
    const view = render(
      <StrictMode>
        <Harness live={false} />
      </StrictMode>,
    );
    await view.findByRole("button", { name: "Widget control" });
    expect(view.container.querySelectorAll('[data-visualization-active="true"]')).toHaveLength(1);
    const live = instances.filter(({ runtime }) => runtime.element.isConnected);
    expect(live).toHaveLength(1);
    expect(live[0]?.runtime.dispose).not.toHaveBeenCalled();
    await act(async () => {
      view.unmount();
      await Promise.resolve();
    });
    expect(live[0]?.runtime.dispose).toHaveBeenCalledOnce();
    expect(instances.every(({ runtime }) => !runtime.element.isConnected)).toBe(true);
  });
  test("state belongs to the displayed Thread and raw file path across source/cache/streaming changes", async () => {
    const view = render(
      <Harness live file="/var/widget.html" sourceThreadId="source-a" cacheKey="revision-a" />,
    );
    await view.findByRole("button", { name: "Widget control" });
    expect(instances[0]?.input.widgetState?.identity).toEqual({
      hostId: "local",
      threadId: "visible-thread",
      path: "/var/widget.html",
      turnId: "turn",
    });
    view.rerender(
      <Harness
        live={false}
        file="/var/widget.html"
        sourceThreadId="source-b"
        cacheKey="revision-b"
      />,
    );
    await waitFor(() => expect(instances).toHaveLength(2));
    expect(instances[1]?.input.widgetState?.identity).toEqual(
      instances[0]?.input.widgetState?.identity,
    );
    expect(instances[0]?.runtime.dispose).toHaveBeenCalledOnce();
    expect(instances[1]?.input.scopeId).not.toBe(instances[0]?.input.scopeId);
  });
  test("copies the same guest image through inline and fullscreen actions", async () => {
    const view = render(<Harness live={false} />);
    fireEvent.click(await view.findByRole("button", { name: "More options" }));
    const copy = await view.findByRole("menuitem", { name: "Copy as image" });
    await act(async () => {
      fireEvent.click(copy);
      await Promise.resolve();
    });
    expect(instances[0]?.runtime.copyAsImage).toHaveBeenCalledOnce();
    const frame = view.container.querySelector<HTMLElement>("[data-inline-visualization] > div");
    if (!frame) throw new Error("Expected the retained presentation frame");
    installPopoverFor(frame);
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Open fullscreen" }));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Copy as image" }));
      await Promise.resolve();
    });
    expect(instances[0]?.runtime.copyAsImage).toHaveBeenCalledTimes(2);
  });

  test("ordinary Markdown lifecycle preserves preview eligibility and the same guest", async () => {
    const view = render(<Harness live />);
    const guest = await view.findByRole("button", { name: "Widget control" });
    expect(view.getByRole("button", { name: "Open fullscreen" })).toBeDefined();
    view.rerender(<Harness live={false} />);
    await view.findByRole("button", { name: "Open fullscreen" });
    expect(view.getByRole("button", { name: "Widget control" })).toBe(guest);
    expect(boundary.create).toHaveBeenCalledOnce();
  });

  test.each(["close-button", "backdrop"] as const)(
    "preview closes through %s while retaining the same guest",
    async (dismissal) => {
      const view = render(<Harness live={false} />);
      const guest = await view.findByRole("button", { name: "Widget control" });
      const open = view.getByRole("button", { name: "Open fullscreen" });
      const frame = view.container.querySelector<HTMLElement>("[data-inline-visualization] > div");
      if (!frame) throw new Error("Expected the retained presentation frame");
      installPopoverFor(frame);
      await act(async () => {
        fireEvent.click(open);
      });
      await view.findByRole("dialog", { name: "Interactive response" });
      expect(view.queryByRole("button", { name: "Open fullscreen" })).toBeNull();
      expect(view.getByRole("button", { name: "Widget control" })).toBe(guest);
      const guestPointer = new Event("pointerdown", { bubbles: true, cancelable: true });
      await act(async () => {
        fireEvent(guest, guestPointer);
      });
      expect(guestPointer.defaultPrevented).toBe(false);
      expect(view.getByRole("dialog", { name: "Interactive response" })).toBe(frame);
      const backdropPointer = new Event("pointerdown", { bubbles: true, cancelable: true });
      await act(async () => {
        if (dismissal === "backdrop") fireEvent(frame, backdropPointer);
        else fireEvent.click(view.getByRole("button", { name: "Exit fullscreen" }));
      });
      expect(backdropPointer.defaultPrevented).toBe(dismissal === "backdrop");
      await waitFor(() =>
        expect(view.queryByRole("dialog", { name: "Interactive response" })).toBeNull(),
      );
      expect(view.getByRole("button", { name: "Widget control" })).toBe(guest);
      expect(boundary.create).toHaveBeenCalledOnce();
    },
  );

  test("a view its reply names early is waited for until the reply ends", async () => {
    boundary.queryPhase = "missing";
    const view = render(<Harness live />);
    await view.findByRole("status", { name: "Loading interactive response" });
    expect(view.queryByRole("alert")).toBeNull();
    view.rerender(<Harness live={false} />);
    expect((await view.findByRole("alert")).textContent).toContain("widget.html");
    expect(view.queryByRole("button", { name: "Open file" })).toBeNull();
  });

  test("a view is read again at each step of its Turn and kept once the Turn ends", async () => {
    let status = "inProgress";
    let length = 2;
    const listeners = new Set<() => void>();
    const owner = {
      subscribeTurn: (_key: string, listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      readTurnDetails: () => ({ status }),
      readItemSlots: () => ({ length, entries: [] }),
    } as unknown as ContextType<typeof CodexTranscriptReadOwnerContext>;
    render(
      <CodexTranscriptReadOwnerContext.Provider value={owner}>
        <Harness live={false} />
      </CodexTranscriptReadOwnerContext.Provider>,
    );
    expect(boundary.read?.preserve).toBe(false);
    const drafted = boundary.revision;
    await act(async () => {
      length = 3;
      listeners.forEach((listener) => listener());
      await Promise.resolve();
    });
    expect(boundary.revision).not.toEqual(drafted);
    expect(boundary.read?.preserve).toBe(false);
    await act(async () => {
      status = "completed";
      listeners.forEach((listener) => listener());
      await Promise.resolve();
    });
    expect(boundary.read?.preserve).toBe(true);
  });

  test("Find highlights assistant text without including widget failure controls", async () => {
    boundary.queryPhase = "error";
    const view = render(
      <section data-content-search-unit-key="assistant-unit">
        <p>Retry the calculation.</p>
        <Harness live={false} />
      </section>,
    );
    const retry = await view.findByRole("button", { name: "Retry" });
    await act(async () => {
      applyLocalConversationSearchHighlights({
        root: view.container,
        query: "Retry",
        target: { turnKey: "turn", unitKey: "assistant-unit", occurrenceIndex: 0 },
      });
    });
    expect(view.container.querySelectorAll("mark")).toHaveLength(1);
    expect(view.container.querySelector("p > mark")?.textContent).toBe("Retry");
    expect(retry.querySelector("mark")).toBeNull();
    expect(retry.parentElement?.querySelector("mark")).toBeNull();
  });

  test("a hosted chat's interactive response says it stays on its host and starts no sandbox", async () => {
    const remote = vi.spyOn(rendererSpace, "isRemoteSpace").mockReturnValue(true);
    try {
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<Harness live={false} />);
        await Promise.resolve();
      });
      expect(view.getByRole("note").textContent).toBe(
        "widget.htmlNot available for chats on this Space's host",
      );
      expect(boundary.create).not.toHaveBeenCalled();
    } finally {
      remote.mockRestore();
    }
  });
});
