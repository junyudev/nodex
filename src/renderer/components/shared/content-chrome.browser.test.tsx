import { act, fireEvent, waitFor } from "@testing-library/react";
import { expect, test, vi, describe } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { useSyncExternalStore, type ComponentProps } from "react";
import "../../globals.css";
import { renderWithAppMaitai, renderWithAppMaitai as render } from "@/test/app-maitai";
import { createSurfaceHistory } from "@/lib/surface-history/owner";
import { createContentHistoryIssueSource } from "@/lib/content-history-issues";
import type { ContentEditIssueSource, ContentEditLocation } from "@/lib/content-edit-issues";
import { parseDatabaseViewId } from "../../../shared/database-identities";
import { NodexModalHost } from "@/lib/modal-registry";
import { ContentRecoveryObserver } from "@/features/document-recovery/recovery-entry";
import { IndexedDbDocumentLocalCheckpointStore } from "@/lib/document-local-checkpoint";
import { documentRecoveryPort } from "@/lib/document-recovery";
import { ContentIssuesControl, ContentIssuesControlView } from "./content-issues-control";
import { ContentSaveStatus } from "./content-save-status";
import "@/globals.css";
import { ReadonlyCodeBlock } from "./readonly-code-block";
import { MAX_WORKER_CODE_UNITS } from "@/lib/markdown/markdown-code-highlight-queue";
import { NfmDocument } from "@/components/board/nfm-renderer";
import { MarkdownRenderer } from "@/features/local-conversation/view/shared/markdown/markdown-renderer";
import { readMarkdown } from "../../../shared/nodex-markdown";
import { contrastRatio, getPaintedBackground, parseComputedColor } from "@/test/color-contrast";
import {
  applyRendererThemeForTest,
  installRendererThemeFixture,
  readRendererThemeColor,
} from "@/test/renderer-theme";

describe("content issues control", () => {
  const libraryId = "library";
  const tasks: ContentEditLocation = {
    libraryId,
    routingContext: { kind: "project", projectId: "project" },
    target: { kind: "view", viewId: parseDatabaseViewId("tasks") },
    label: "Tasks",
  };
  function Issues({
    source,
    openLocation,
  }: {
    readonly source: ContentEditIssueSource;
    readonly openLocation?: ComponentProps<typeof ContentIssuesControlView>["onOpenLocation"];
  }) {
    const issues = useSyncExternalStore(source.subscribe, source.getIssues);
    return (
      <ContentIssuesControlView
        issues={issues}
        projects={[{ id: "project", name: "Research" }]}
        onOpenLocation={openLocation}
      />
    );
  }
  async function click(
    view: ReturnType<typeof renderWithAppMaitai>,
    name: string | RegExp,
    role: "button" | "menuitem" = "button",
  ) {
    await act(async () => {
      fireEvent.click(view.getByRole(role, { name }));
      await Promise.resolve();
    });
    // Floating surfaces finish their open/close lifecycle on the next browser frame.
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
  async function openClearConfirmation(view: ReturnType<typeof renderWithAppMaitai>) {
    await click(view, /^More actions for /);
    await click(view, "Clear undo history", "menuitem");
  }
  function recoveringHistory(retryGate?: Promise<void>) {
    const requests: number[] = [];
    let content = 0;
    const history = createSurfaceHistory({
      adapter: {
        describe: () => "Move Pages",
        locate: () => tasks,
        prepare: async (request: number) => ({ kind: "submit", request }),
        prepareInverse: async (request: number) => ({ kind: "submit", request }),
        submit: async (request: number) => {
          requests.push(request);
          if (requests.length === 1) {
            content++;
            return { kind: "unknown", reason: "The reply was lost." };
          }
          await retryGate;
          return { kind: "committed", receipt: request };
        },
        interpret: (receipt: number) => ({ kind: "reversible", inverse: -receipt }),
      },
    });
    return {
      history,
      source: createContentHistoryIssueSource(libraryId, history),
      requests,
      content: () => content,
    };
  }

  test("ordinary save progress stays local and never moves the content", async () => {
    let activity = { pending: 0, acknowledged: 0, awaitingView: 0, unknown: 0 };
    const listeners = new Set<() => void>();
    const source = {
      getActivity: () => activity,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const view = renderWithAppMaitai(
      <>
        <ContentIssuesControlView issues={[]} />
        <main aria-label="Database view" style={{ position: "relative", height: 200 }}>
          <p>Pages</p>
          <ContentSaveStatus source={source} />
        </main>
      </>,
    );
    const content = view.getByRole("main");
    const original = content.getBoundingClientRect().toJSON();
    try {
      expect(view.queryByRole("button", { name: "Content issues" })).toBeNull();
      await act(async () => {
        activity = { pending: 1, acknowledged: 0, awaitingView: 0, unknown: 0 };
        listeners.forEach((listener) => listener());
      });
      expect(view.queryByRole("status")).toBeNull();
      await waitFor(() => expect(view.getByRole("status").textContent).toBe("Saving…"));
      await act(async () => {
        activity = { pending: 0, acknowledged: 1, awaitingView: 1, unknown: 0 };
        listeners.forEach((listener) => listener());
      });
      expect(view.getByRole("status").textContent).toBe("Changes saved. Updating view…");
      // An acknowledged edit the View already presents needs no catch-up status.
      await act(async () => {
        activity = { pending: 0, acknowledged: 1, awaitingView: 0, unknown: 0 };
        listeners.forEach((listener) => listener());
      });
      expect(view.queryByRole("status")).toBeNull();
      expect(content.getBoundingClientRect().toJSON()).toEqual(original);
      await act(async () => {
        activity = { pending: 0, acknowledged: 0, awaitingView: 0, unknown: 0 };
        listeners.forEach((listener) => listener());
      });
      expect(view.queryByRole("status")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("an issue locates its original View and confirms the existing request exactly once", async () => {
    await page.viewport(560, 360);
    let completeRetry!: () => void;
    const retryGate = new Promise<void>((resolve) => {
      completeRetry = resolve;
    });
    const { history, source, requests, content } = recoveringHistory(retryGate);
    await history.execute(1).result;
    const openLocation = vi.fn();
    const view = renderWithAppMaitai(<Issues source={source} openLocation={openLocation} />);
    try {
      await click(view, "Content issues");
      await click(view, "Open Tasks in Research");
      expect(openLocation).toHaveBeenCalledExactlyOnceWith(tasks);
      await click(view, "Content issues");
      await page.screenshot({
        path: "../../../../runs.local/history-regression-artifacts/content-issues-recovery.png",
      });
      await click(view, "Check again");
      await waitFor(() => expect(view.getByRole("button", { name: "Check again" })).toBeDisabled());
      expect(view.getByRole("button", { name: "Check again" })).toHaveAttribute(
        "aria-busy",
        "true",
      );
      expect(requests).toEqual([1, 1]);
      await click(view, "Check again");
      expect(requests).toEqual([1, 1]);
      await act(async () => completeRetry());
      await waitFor(() =>
        expect(view.queryByRole("button", { name: "Content issues" })).toBeNull(),
      );
      expect(requests).toEqual([1, 1]);
      expect(content()).toBe(1);
      expect(history.snapshot().undo.status).toBe("ready");
    } finally {
      view.unmount();
      history.close();
    }
  });

  test("removing the last local edit clears Content issues in the same window", async () => {
    const store = new IndexedDbDocumentLocalCheckpointStore(indexedDB);
    await store.quarantine(
      {
        documentId: "document:offline",
        storeEpoch: "epoch:old",
        generation: 1,
        headSeq: 1,
        state: new Uint8Array([0, 0]),
        updatedAt: "2026-09-04T00:00:00.000Z",
        recoveryId: "draft:offline",
        schema: { ownerType: "page", schemaKey: "nodex.page", schemaVersion: 1 },
        error: { code: "unknown", message: "uncertain", retryable: false, resetRequired: false },
      },
      { maxStateBytes: 200_000 },
    );
    const subscribe = vi.spyOn(documentRecoveryPort, "subscribe").mockReturnValue(() => {});
    const read = vi.spyOn(documentRecoveryPort, "read").mockResolvedValue({
      ok: true,
      storeEpoch: "epoch:current",
      value: { kind: "list", page: { drafts: [], pending_count: 0 } },
    });
    const view = renderWithAppMaitai(
      <>
        <ContentRecoveryObserver libraryId={libraryId} />
        <ContentIssuesControl libraryId={libraryId} />
        <NodexModalHost />
      </>,
    );
    try {
      const badge = await view.findByRole("button", { name: "Content issues" });
      await click(view, "Content issues");
      await click(view, "Review edits");
      await view.findByRole("button", { name: "Remove" });
      await click(view, "Remove");
      await click(view, "Remove permanently");
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
      expect(badge.isConnected).toBe(false);
      expect(view.queryByRole("button", { name: "Content issues" })).toBeNull();
    } finally {
      view.unmount();
      read.mockRestore();
      subscribe.mockRestore();
    }
  });

  test("clear confirmation survives its trigger and changes no content", async () => {
    const { history, source, content } = recoveringHistory();
    await history.execute(1).result;
    const parentPointer = vi.fn();
    const layout = (show: boolean) => (
      <>
        <section onPointerDown={parentPointer}>{show ? <Issues source={source} /> : null}</section>
        <NodexModalHost />
      </>
    );
    const view = renderWithAppMaitai(layout(true));
    try {
      await click(view, "Content issues");
      await openClearConfirmation(view);
      const title = await view.findByRole("heading", { name: "Clear undo history?" });
      await act(async () => {
        fireEvent.pointerDown(title);
        await Promise.resolve();
      });
      expect(parentPointer).not.toHaveBeenCalled();
      view.rerender(layout(false));
      expect(view.getByRole("dialog")).toBeTruthy();
      await page.screenshot({
        path: "../../../../runs.local/history-regression-artifacts/clear-history-confirmation.png",
      });
      await click(view, "Clear undo history");
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
      expect(history.snapshot().undo.status).toBe("empty");
      expect(content()).toBe(1);
    } finally {
      view.unmount();
      history.close();
    }
  });

  test("a late clear confirmation cannot discard newer edits", async () => {
    const { history, source } = recoveringHistory();
    await history.execute(1).result;
    const view = renderWithAppMaitai(
      <>
        <Issues source={source} />
        <NodexModalHost />
      </>,
    );
    try {
      await click(view, "Content issues");
      await openClearConfirmation(view);
      await view.findByRole("dialog");
      await act(async () => {
        await history.recover().result;
        await history.execute(2).result;
      });
      await click(view, "Clear undo history");
      expect(await view.findByRole("alert")).toMatchTextContent("The content history changed");
      expect(history.snapshot().undo.status).toBe("ready");
      await click(view, "Cancel");
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    } finally {
      view.unmount();
      history.close();
    }
  });

  test("an action nobody can confirm any more offers no ineffective retry, and Undo gets past it", async () => {
    let content = 0;
    const history = createSurfaceHistory({
      adapter: {
        describe: () => "Move Pages",
        prepare: async (request: number) => ({ kind: "submit", request }),
        prepareInverse: async (request: number) => ({ kind: "submit", request }),
        submit: async (request: number) => {
          content += request;
          return { kind: "unrecoverable", reason: "Its receipt is no longer kept." };
        },
        interpret: (receipt: number) => ({ kind: "reversible", inverse: -receipt }),
      },
    });
    await history.execute(1).result;
    const source = createContentHistoryIssueSource(libraryId, history);
    const view = renderWithAppMaitai(<Issues source={source} />);
    try {
      await click(view, "Content issues");
      expect(view.queryByRole("button", { name: /Retry|Check again/ })).toBeNull();
      expect(view.queryByRole("menuitem", { name: "Clear undo history" })).toBeNull();
      await click(view, /^More actions for /);
      expect(view.getByRole("menuitem", { name: "Clear undo history" })).toBeTruthy();
      await act(async () => {
        expect((await history.request("undo").result).status).toBe("blocked");
      });
      await waitFor(() =>
        expect(view.queryByRole("button", { name: "Content issues" })).toBeNull(),
      );
      expect(content).toBe(1);
    } finally {
      view.unmount();
      history.close();
    }
  });
});

describe("readonly code block", () => {
  installRendererThemeFixture();

  // Whitespace and `&&` take the theme's ordinary foreground, which is the first token to vanish
  // when a light color is painted on the dark surface.
  const source = "```bash\nbrew install --cask qlvideo && qlmanage -r cache\n```";

  const surfaces = {
    "assistant thread": () => <MarkdownRenderer content={source} dialect="conversation" />,
    "user message": () => <NfmDocument blocks={readMarkdown(source)} density="message" />,
  };

  describe.each(["light", "dark"] as const)("read-only code in the %s scheme", (theme) => {
    test.each(Object.keys(surfaces) as (keyof typeof surfaces)[])(
      "keeps every %s token legible against the composited surface",
      async (surface) => {
        applyRendererThemeForTest(theme);
        const Subject = surfaces[surface];
        const view = render(
          <div style={{ background: "var(--background)" }}>
            <Subject />
          </div>,
        );
        try {
          const block = view.container.querySelector<HTMLElement>("[data-readonly-code-block]")!;
          const tokens = await waitFor(() => {
            const rendered = [...block.querySelectorAll<HTMLElement>("code > span > span")];
            if (rendered.length < 2) throw new Error("Shiki tokens did not render");
            return rendered;
          });
          const background = getPaintedBackground(block);
          const ratios = tokens.map((token) => ({
            text: token.textContent,
            ratio: contrastRatio(parseComputedColor(getComputedStyle(token).color), background),
          }));

          expect(
            Math.min(...ratios.map(({ ratio }) => ratio)),
            `${theme} ${surface} contrast: ${JSON.stringify(ratios)}`,
          ).toBeGreaterThanOrEqual(4.5);
        } finally {
          view.unmount();
        }
      },
    );
  });

  test.each(["light", "dark"] as const)(
    "conversation code reads in the shared %s Code palette",
    async (theme) => {
      applyRendererThemeForTest(theme);
      const view = render(
        <MarkdownRenderer
          content={'```json\n{ "name": "nodex", "count": 2 }\n```'}
          dialect="conversation"
        />,
      );
      try {
        const color = (text: string) => {
          const token = [
            ...view.container.querySelectorAll<HTMLElement>(
              "[data-readonly-code-block] code span span",
            ),
          ].find((candidate) => candidate.textContent?.includes(text));
          if (!token) throw new Error(`No token for ${text}`);
          return getComputedStyle(token).color;
        };
        await waitFor(() => {
          expect(color("name")).toBe(readRendererThemeColor("--color-codex-syntax-attribute"));
          expect(color("nodex")).toBe(readRendererThemeColor("--color-codex-syntax-string"));
          expect(color("2")).toBe(readRendererThemeColor("--color-codex-syntax-literal"));
        });
      } finally {
        view.unmount();
      }
    },
  );

  test("one Wrap toggle rewraps every read-only code block without changing its source", async () => {
    const line = `const values = [${Array.from({ length: 40 }, (_, index) => index).join(", ")}];`;
    const fence = (value: string) => `\`\`\`ts\n${value}\n\`\`\``;
    const view = render(
      <div style={{ width: 360 }}>
        <MarkdownRenderer content={`${fence(line)}\n\n${fence(`${line} // second`)}`} />
      </div>,
    );
    const blocks = () => [
      ...view.container.querySelectorAll<HTMLElement>("[data-readonly-code-block]"),
    ];
    const overflows = (block: HTMLElement) => {
      const pre = block.querySelector("pre")!;
      return pre.scrollWidth > pre.clientWidth;
    };
    const toggle = async () => {
      const button = blocks()[0]!.querySelector<HTMLButtonElement>(
        '[data-code-block-action="wrap"]',
      )!;
      await act(async () => {
        button.click();
        await Promise.resolve();
      });
    };
    try {
      await waitFor(() => expect(blocks()).toHaveLength(2));
      expect(blocks().every(overflows)).toBe(true);
      const sources = blocks().map((block) => block.querySelector("code")!.textContent);

      await toggle();
      await waitFor(() => expect(blocks().some(overflows)).toBe(false));
      for (const block of blocks()) {
        const wrap = block.querySelector('[data-code-block-action="wrap"]')!;
        expect(wrap.getAttribute("aria-pressed")).toBe("true");
        expect(wrap.getAttribute("aria-label")).toBe("Disable word wrap");
      }
      expect(blocks().map((block) => block.querySelector("code")!.textContent)).toEqual(sources);

      await toggle();
      await waitFor(() => expect(blocks().every(overflows)).toBe(true));
    } finally {
      view.unmount();
    }
  });

  const blockCode = (container: ParentNode) => container.querySelector<HTMLElement>("figure code")!;
  const tokenPaint = (code: HTMLElement) => code.querySelector<HTMLElement>("span > span");
  const waitForTokens = (code: HTMLElement) =>
    waitFor(() => expect(tokenPaint(code)).not.toBeNull());

  test("conversation code first requests tokens near the viewport", async () => {
    const post = vi.spyOn(Worker.prototype, "postMessage");
    const content = 'const nearViewport = "ready";';
    const view = render(
      <div style={{ paddingTop: window.innerHeight + 1_500 }}>
        <MarkdownRenderer content={"```ts\n" + content + "\n```"} dialect="conversation" />
      </div>,
    );
    try {
      const code = await waitFor(() => {
        const element = blockCode(view.container);
        expect(element?.textContent).toBe(content);
        return element;
      });
      await act(async () => {
        await new Promise<void>((resolve) => {
          const observer = new IntersectionObserver(
            () => {
              observer.disconnect();
              resolve();
            },
            { rootMargin: "600px 0px" },
          );
          observer.observe(code);
        });
      });
      expect(code.getBoundingClientRect().top).toBeGreaterThan(window.innerHeight + 600);
      expect(post).not.toHaveBeenCalled();
      expect(tokenPaint(code)).toBeNull();

      await act(async () => {
        code.scrollIntoView();
      });
      await waitForTokens(code);
      expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: content }));
    } finally {
      view.unmount();
      post.mockRestore();
    }
  });

  test("streaming retains matching tokens, repaints for theme, and discards rewritten or retyped code", async () => {
    applyRendererThemeForTest("light");
    const post = vi.spyOn(Worker.prototype, "postMessage");
    const code = 'const prefix = "value";';
    const suffix = "\n  console.log(prefix);";
    const view = render(<ReadonlyCodeBlock code={code} language="ts" incomplete />);
    const displayed = blockCode(view.container);
    try {
      await waitForTokens(displayed);
      const colored = tokenPaint(displayed)!;
      const light = getComputedStyle(colored).color;
      const requests = post.mock.calls.length;
      applyRendererThemeForTest("dark");
      expect(tokenPaint(displayed)).toBe(colored);
      expect(getComputedStyle(colored).color).not.toBe(light);
      expect(post).toHaveBeenCalledTimes(requests);

      view.rerender(<ReadonlyCodeBlock code={code + suffix} language="ts" incomplete />);
      expect(displayed.textContent).toBe(code + suffix);
      expect(tokenPaint(displayed)).toBe(colored);
      expect(colored.parentElement?.lastChild).toMatchObject({ nodeValue: suffix });

      const rewritten = "let rewritten = 7;";
      view.rerender(<ReadonlyCodeBlock code={rewritten} language="ts" />);
      expect(displayed.textContent).toBe(rewritten);
      expect(tokenPaint(displayed)).toBeNull();
      await waitForTokens(displayed);

      view.rerender(<ReadonlyCodeBlock code={rewritten} language="bash" />);
      expect(displayed.textContent).toBe(rewritten);
      expect(tokenPaint(displayed)).toBeNull();
      await waitForTokens(displayed);
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ language: "bash" }));
    } finally {
      view.unmount();
      post.mockRestore();
    }
  });

  test("plain and oversized blocks skip the worker and Copy preserves the source", async () => {
    const post = vi.spyOn(Worker.prototype, "postMessage");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const source = "  first\n\tsecond\n";
    const view = render(
      <>
        <ReadonlyCodeBlock code={source} language="made-up" />
        <ReadonlyCodeBlock code={"x".repeat(MAX_WORKER_CODE_UNITS + 1)} language="ts" />
        <ReadonlyCodeBlock code="plain" language="plaintext" incomplete />
      </>,
    );
    try {
      const [copy, , disabled] = view.getAllByRole("button", { name: "Copy code to clipboard" });
      expect(disabled).toBeDisabled();
      await act(async () => copy!.click());
      expect(writeText).toHaveBeenCalledExactlyOnceWith(source);
      expect(blockCode(view.container).textContent).toBe(source);
      expect(post).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      post.mockRestore();
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("worker failure leaves text readable and falls back for a small visible block", async () => {
    const post = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(() => {
      throw new DOMException("Worker unavailable", "InvalidStateError");
    });
    const source = 'const useFallback = "small snippet";';
    const view = render(<ReadonlyCodeBlock code={source} language="ts" />);
    try {
      const code = blockCode(view.container);
      expect(code.textContent).toBe(source);
      expect(tokenPaint(code)).toBeNull();
      await waitForTokens(code);
      expect(code.textContent).toBe(source);
      expect(post).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      post.mockRestore();
    }
  });
});
