import { describe, expect, test } from "vite-plus/test";
import { act, waitFor } from "@testing-library/react";
import { createElement, useLayoutEffect, useMemo } from "react";
import { browserPagePlaceMarks } from "@/lib/browser-page-place";
import { render, settleAsyncRender } from "../../test/dom";
import {
  ContentSearchProvider,
  useContentSearch,
  useRegisterContentSearchBrowserTarget,
  useRegisterContentSearchSource,
  type ContentSearchBrowserTarget,
  type ContentSearchController,
  type ContentSearchLocalSource,
} from "./content-search-context";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

describe("ContentSearchProvider", () => {
  test("a retired Find handle cannot keep exposing its old surface", async () => {
    const oldHost = document.createElement("div");
    const currentHost = document.createElement("div");
    for (const host of [oldHost, currentHost]) host.setAttribute("role", "dialog");
    let controller: ContentSearchController | undefined;

    function FindSource({ host }: { readonly host: HTMLElement }) {
      const source = useMemo<ContentSearchLocalSource>(
        () => ({
          domain: "conversation",
          contextId: "conversation:thread",
          root: () => host,
          search: (query) => ({ query, matches: [], totalMatches: 0, capped: false }),
          activate: () => {},
          clear: () => {},
        }),
        [host],
      );
      useRegisterContentSearchSource(source);
      return null;
    }

    function Probe({ host }: { readonly host: HTMLElement }) {
      const current = useContentSearch();
      useLayoutEffect(() => {
        controller = current;
      }, [current]);
      return createElement(FindSource, { host });
    }

    const view = render(
      createElement(ContentSearchProvider, null, createElement(Probe, { host: oldHost })),
    );
    await waitFor(() => expect(controller?.findHost?.()).toBe(oldHost));
    const previousFindHost = controller?.findHost;
    await act(async () => {
      view.rerender(
        createElement(ContentSearchProvider, null, createElement(Probe, { host: currentHost })),
      );
    });

    expect(controller?.findHost?.()).toBe(currentHost);
    expect(previousFindHost?.()).toBeNull();
  });

  test("aborts the previous local ensureVisible before activating the next match", async () => {
    const ensureSignals: AbortSignal[] = [];
    const activatedIds: string[] = [];
    let controller: ContentSearchController | null = null;

    function Probe() {
      const currentController = useContentSearch();
      useLayoutEffect(() => {
        controller = currentController;
      }, [currentController]);
      const source = useMemo<ContentSearchLocalSource>(
        () => ({
          domain: "conversation",
          contextId: "conversation:thread",
          root: () => null,
          search: (query) => ({
            query,
            totalMatches: 2,
            capped: false,
            matches: [
              {
                id: "match-1",
                domain: "conversation",
                contextId: "conversation:thread",
                ordinal: 0,
                label: "needle one",
                meta: {},
              },
              {
                id: "match-2",
                domain: "conversation",
                contextId: "conversation:thread",
                ordinal: 1,
                label: "needle two",
                meta: {},
              },
            ],
          }),
          ensureVisible: (_match, { signal }) => {
            ensureSignals.push(signal);
            if (ensureSignals.length > 1) return;
            return new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          },
          activate: (match) => {
            activatedIds.push(match.id);
          },
          clear: () => {},
        }),
        [],
      );
      useRegisterContentSearchSource(source);
      return createElement("div");
    }

    render(createElement(ContentSearchProvider, null, createElement(Probe)));
    await settleAsyncRender();

    if (!controller) throw new Error("Expected content search controller");
    await act(async () => {
      controller?.requestOpen({ preferredDomain: "conversation" });
      controller?.setQuery("needle");
    });
    await waitFor(() => {
      expect(ensureSignals.length).toBe(1);
    });

    expect(activatedIds.length).toBe(0);

    await act(async () => {
      controller?.step("next");
    });
    await waitFor(() => {
      expect(ensureSignals[0]?.aborted ?? false).toBe(true);
      expect(ensureSignals.length).toBe(2);
      expect(activatedIds[0] ?? "").toBe("match-2");
    });
  });

  test("does not activate stale local results after the query changes", async () => {
    const oldSearch = createDeferred<Awaited<ReturnType<ContentSearchLocalSource["search"]>>>();
    const activatedQueries: string[] = [];
    const searchedQueries: string[] = [];
    let controller: ContentSearchController | null = null;

    function Probe() {
      const currentController = useContentSearch();
      useLayoutEffect(() => {
        controller = currentController;
      }, [currentController]);
      const source = useMemo<ContentSearchLocalSource>(
        () => ({
          domain: "conversation",
          contextId: "conversation:thread",
          root: () => null,
          search: (query) => {
            searchedQueries.push(query);
            if (query === "old") return oldSearch.promise;
            return {
              query,
              totalMatches: 0,
              capped: false,
              matches: [],
            };
          },
          activate: (_match, query) => {
            activatedQueries.push(query);
          },
          clear: () => {},
        }),
        [],
      );
      useRegisterContentSearchSource(source);
      return createElement("div");
    }

    render(createElement(ContentSearchProvider, null, createElement(Probe)));
    await settleAsyncRender();

    if (!controller) throw new Error("Expected content search controller");
    await act(async () => {
      controller?.requestOpen({ preferredDomain: "conversation" });
      controller?.setQuery("old");
    });
    await waitFor(() => {
      expect(searchedQueries[0] ?? "").toBe("old");
    });
    await act(async () => {
      controller?.setQuery("new");
      oldSearch.resolve({
        query: "old",
        totalMatches: 1,
        capped: false,
        matches: [
          {
            id: "old-match",
            domain: "conversation",
            contextId: "conversation:thread",
            ordinal: 0,
            label: "old",
            meta: {},
          },
        ],
      });
    });
    await waitFor(() => {
      expect(searchedQueries[1] ?? "").toBe("new");
      expect(controller?.state.loadingDomain ?? null).toBe(null);
      expect(controller?.state.resultByDomain.conversation?.query ?? "").toBe("new");
    });

    expect(activatedQueries.length).toBe(0);
  });

  test("aborts an in-flight local search when the query changes", async () => {
    const searchSignals: AbortSignal[] = [];
    const searchedQueries: string[] = [];
    let controller: ContentSearchController | null = null;

    function Probe() {
      const currentController = useContentSearch();
      useLayoutEffect(() => {
        controller = currentController;
      }, [currentController]);
      const source = useMemo<ContentSearchLocalSource>(
        () => ({
          domain: "diff",
          contextId: "diff:thread",
          root: () => null,
          search: (query, _limit, options) => {
            searchedQueries.push(query);
            if (options) searchSignals.push(options.signal);
            return new Promise((resolve) => {
              options?.signal.addEventListener(
                "abort",
                () => {
                  resolve({ query, matches: [], totalMatches: 0, capped: false });
                },
                { once: true },
              );
            });
          },
          activate: () => {},
          clear: () => {},
        }),
        [],
      );
      useRegisterContentSearchSource(source);
      return createElement("div");
    }

    render(createElement(ContentSearchProvider, null, createElement(Probe)));
    await settleAsyncRender();

    if (!controller) throw new Error("Expected content search controller");
    await act(async () => {
      controller?.requestOpen({ preferredDomain: "diff" });
      controller?.setQuery("old");
    });
    await waitFor(() => {
      expect(searchedQueries).toEqual(["old"]);
    });

    await act(async () => {
      controller?.setQuery("new");
    });
    await waitFor(() => {
      expect(searchSignals[0]?.aborted).toBe(true);
      expect(searchedQueries).toEqual(["old", "new"]);
    });
  });

  test("cycles within stored matches when the exact total is capped", async () => {
    const activatedIds: string[] = [];
    let controller: ContentSearchController | null = null;

    function Probe() {
      const currentController = useContentSearch();
      useLayoutEffect(() => {
        controller = currentController;
      }, [currentController]);
      const source = useMemo<ContentSearchLocalSource>(
        () => ({
          domain: "diff",
          contextId: "diff:thread",
          root: () => null,
          search: (query) => ({
            query,
            totalMatches: 300,
            capped: true,
            matches: [
              { id: "match-1", domain: "diff", contextId: "diff:thread", ordinal: 1 },
              { id: "match-2", domain: "diff", contextId: "diff:thread", ordinal: 2 },
            ],
          }),
          activate: (match) => {
            activatedIds.push(match.id);
          },
          clear: () => {},
        }),
        [],
      );
      useRegisterContentSearchSource(source);
      return createElement("div");
    }

    render(createElement(ContentSearchProvider, null, createElement(Probe)));
    await settleAsyncRender();

    if (!controller) throw new Error("Expected content search controller");
    await act(async () => {
      controller?.requestOpen({ preferredDomain: "diff" });
      controller?.setQuery("needle");
    });
    await waitFor(() => {
      expect(activatedIds.at(-1)).toBe("match-1");
    });

    await act(async () => {
      controller?.step("previous");
    });
    await waitFor(() => {
      expect(activatedIds.at(-1)).toBe("match-2");
      expect(controller?.state.activeIndexByDomain.diff).toBe(1);
    });
  });
});

test("Find searches the one of two Browser pages that the keyboard is in", async () => {
  const pages = [
    { browserTabId: "left", found: { query: "words", activeMatchOrdinal: 1, matchCount: 3 } },
    { browserTabId: "right", found: { query: "words", activeMatchOrdinal: 2, matchCount: 7 } },
  ].map((page) => ({ ...page, browserConversationId: "chat", browserViewScopeId: "window" }));
  const asked: string[] = [];
  let find!: ContentSearchController;
  function BrowserPage({ page }: { readonly page: (typeof pages)[number] }) {
    const target = useMemo<ContentSearchBrowserTarget>(
      () => ({
        ...page,
        ready: true,
        command: async ({ type }) => {
          asked.push(`${type} ${page.browserTabId}`);
          return { ok: true };
        },
      }),
      [page],
    );
    useRegisterContentSearchBrowserTarget(target, page.found);
    return (
      <div {...browserPagePlaceMarks(page)}>
        <button>{page.browserTabId}</button>
      </div>
    );
  }
  function ReadFind() {
    const current = useContentSearch();
    useLayoutEffect(() => {
      find = current;
    }, [current]);
    return null;
  }
  const view = render(
    <ContentSearchProvider>
      <ReadFind />
      {pages.map((page) => (
        <BrowserPage key={page.browserTabId} page={page} />
      ))}
    </ContentSearchProvider>,
  );
  await settleAsyncRender();
  const openFrom = (browserTabId: string, query?: string) =>
    act(async () => {
      view.getByRole("button", { name: browserTabId }).focus();
      find.requestOpen({ query });
    });

  await openFrom("left", "words");
  expect(find.resultLabel).toBe("1 / 3 results");
  await act(async () => find.step("next"));
  expect(asked.splice(0)).toEqual(["set-find-query left", "find-next left"]);

  await openFrom("right");
  expect(find.resultLabel).toBe("2 / 7 results");
  expect(asked.splice(0)).toEqual(["close-find left", "set-find-query right"]);
  view.unmount();
});

test.each(["conversation", "diff", "browser"] as const)(
  "Find navigation routes next/previous through the %s domain",
  async (domain) => {
    const { handleWorkbenchShortcut } = await import("@/lib/use-workbench-shortcuts");
    let controller: ContentSearchController | undefined;
    const found = { query: "needle", activeMatchOrdinal: 1, matchCount: 2 };
    const browserCommands: string[] = [];
    const activated: number[] = [];
    function Probe() {
      const current = useContentSearch();
      useLayoutEffect(() => {
        controller = current;
      }, [current]);
      const source = useMemo<ContentSearchLocalSource | null>(
        () =>
          domain === "browser"
            ? null
            : {
                domain,
                contextId: domain,
                root: () => null,
                search: (query) => ({
                  query,
                  totalMatches: 2,
                  capped: false,
                  matches: [0, 1].map((ordinal) => ({
                    id: `${ordinal}`,
                    domain,
                    contextId: domain,
                    ordinal,
                  })),
                }),
                activate: (match) => {
                  activated.push(match.ordinal);
                },
                clear: () => undefined,
              },
        [],
      );
      useRegisterContentSearchSource(source);
      const target = useMemo(
        () => ({
          browserConversationId: "browser",
          browserViewScopeId: "main",
          browserTabId: "tab",
          ready: true,
          command: async (command: { type: string }) => {
            browserCommands.push(command.type);
            return { ok: true as const };
          },
        }),
        [],
      );
      useRegisterContentSearchBrowserTarget(domain === "browser" ? target : null, found);
      return null;
    }
    const view = render(
      <ContentSearchProvider>
        <Probe />
      </ContentSearchProvider>,
    );
    await act(async () => {
      controller?.requestOpen({ preferredDomain: domain, query: "needle" });
    });
    await waitFor(() => expect(controller?.navigationDisabled).toBe(false));
    for (const shiftKey of [false, true]) {
      await act(async () => {
        expect(
          handleWorkbenchShortcut(
            { key: "g", ctrlKey: true, metaKey: false, altKey: false, shiftKey, target: null },
            { projectOrder: [], switchToProjectIndex: () => undefined },
            false,
          ),
        ).toBe(true);
      });
      if (domain !== "browser")
        await waitFor(() => expect(activated.at(-1)).toBe(shiftKey ? 0 : 1));
    }
    if (domain === "browser")
      expect(browserCommands.slice(-2)).toEqual(["find-next", "find-previous"]);
    view.unmount();
  },
);
