import { describe, expect, test } from "vite-plus/test";
import {
  buildBrowserAddressSuggestions,
  type BrowserAddressWorkspaceCandidate,
} from "./browser-address-suggestions";
import {
  createBrowserTabFaviconState,
  reconcileBrowserTabFaviconState,
  resolveBrowserTabFaviconPhase,
} from "./browser-tab-favicon";

describe("browser address suggestions", () => {
  const candidate = (
    id: string,
    kind: BrowserAddressWorkspaceCandidate["kind"],
    title: string,
  ): BrowserAddressWorkspaceCandidate => ({ id, kind, title });
  const titlePage = (
    id: string,
    title: string,
    quality: "exact" | "prefix" | "typo" = "exact",
  ) => ({
    ...candidate(id, "content", title),
    pageMatches: [{ source: "title" as const, quality, parts: [] }],
  });

  const rowIds = (query: string, candidates: readonly BrowserAddressWorkspaceCandidate[]) =>
    buildBrowserAddressSuggestions(query, candidates).map((row) => row.id);

  describe("Browser address suggestions", () => {
    test("matches tools and tabs only at word starts, with locale-aware casing and punctuation", () => {
      expect(
        rowIds("  TE  ", [
          candidate("tool", "launch-action", "Terminal"),
          candidate("tab", "switch-tab", "My—Terminal"),
          candidate("middle", "switch-tab", "Notes"),
        ]),
      ).toEqual(["tool", "tab", "typed"]);
      expect(rowIds("ÉD", [candidate("accented", "switch-tab", "Mon Éditeur")])).toEqual([
        "accented",
        "typed",
      ]);
      expect(
        rowIds("new pa", [
          candidate("tool", "launch-action", "New page"),
          candidate("tab", "switch-tab", "Renew page"),
        ]),
      ).toEqual(["tool", "typed"]);
    });

    test("offers an aliased tool once, behind a direct title match", () => {
      const tool = {
        ...candidate("tasks", "launch-action", "项目任务"),
        aliases: ["数据库视图", "数据库"],
      };
      expect(
        rowIds("数据库", [
          tool,
          candidate("team", "switch-tab", "团队 数据库"),
          candidate("db", "switch-tab", "数据库"),
        ]),
      ).toEqual(["db", "team", "tasks", "typed"]);
      expect(rowIds("任务", [tool])).toEqual(["tasks", "typed"]);
    });

    test("orders exact, prefix and word-substring matches, then tools before tabs, preserving source order", () => {
      expect(
        rowIds("term", [
          candidate("substring-tab", "switch-tab", "My Terminal"),
          candidate("prefix-tab", "switch-tab", "Terminal"),
          candidate("exact-tab", "switch-tab", "Term"),
          candidate("prefix-tool-1", "launch-action", "Terminal"),
          candidate("substring-tool", "launch-action", "Open Terminal"),
          candidate("prefix-tool-2", "launch-action", "Terminal tools"),
          candidate("exact-tool", "launch-action", "Term"),
        ]),
      ).toEqual([
        "exact-tool",
        "exact-tab",
        "prefix-tool-1",
        "prefix-tool-2",
        "prefix-tab",
        "substring-tool",
        "substring-tab",
        "typed",
      ]);
    });

    test("keeps body-only Page evidence and ranks strong hits ahead of typos", () => {
      const bodyOnly = {
        ...candidate("body", "content", "Storage notes"),
        pageMatches: [
          {
            source: "body" as const,
            quality: "exact" as const,
            blockId: "block:1",
            blockType: "paragraph",
            parts: [{ text: "迁移", highlighted: true }],
          },
        ],
      };
      expect(rowIds("迁移", [bodyOnly])).toEqual(["typed", "body"]);
      // A title match leads even when the body matches too.
      const titleAndBody = {
        ...bodyOnly,
        id: "title-and-body",
        pageMatches: [
          { source: "title" as const, quality: "prefix" as const, parts: [] },
          ...bodyOnly.pageMatches,
        ],
      };
      expect(rowIds("迁移", [bodyOnly, titleAndBody])).toEqual(["title-and-body", "typed", "body"]);
      expect(
        rowIds("Ｍｉｇｒａｔｉｏｎ", [
          titlePage("loose", "Migartion", "typo"),
          bodyOnly,
          titlePage("title", "PageMigration"),
        ]),
      ).toEqual(["title", "typed", "body", "loose"]);
    });

    test("keeps Space content in relevance order, counting title-only catalog matches as strong", () => {
      expect(
        rowIds("plan", [
          titlePage("loose", "Plna", "typo"),
          candidate("database", "content", "Plans"),
          ...Array.from({ length: 7 }, (_, i) => titlePage(`page-${i}`, `Plan ${i}`)),
        ]),
      ).toEqual(["database", "page-0", "page-1", "page-2", "page-3", "page-4", "page-5", "typed"]);
    });

    test("puts URL navigation first even when workspace titles match", () => {
      const rows = buildBrowserAddressSuggestions("example.com", [
        candidate("tab", "switch-tab", "example.com"),
        titlePage("page", "example.com docs"),
      ]);
      expect(rows.map((row) => row.id)).toEqual(["typed", "tab", "page"]);
      expect(rows[0]).toMatchObject({ kind: "url", title: "example.com" });
      expect(buildBrowserAddressSuggestions("local development", [])[0]).toMatchObject({
        kind: "search",
      });
      expect(buildBrowserAddressSuggestions("localhost:3000", [])[0]).toMatchObject({
        kind: "url",
      });
    });

    test("classifies typed paths and schemes with the same normalization as address submission", () => {
      expect(buildBrowserAddressSuggestions("/tmp/page.html", [])[0]).toMatchObject({
        kind: "url",
      });
      expect(buildBrowserAddressSuggestions("/tmp/page.html\n", [])[0]).toMatchObject({
        kind: "search",
      });
      expect(buildBrowserAddressSuggestions("javascript:alert(1)", [])[0]).toMatchObject({
        kind: "search",
      });
      expect(buildBrowserAddressSuggestions("github.io", [])[0]).toMatchObject({ kind: "search" });
    });

    test.each(["www.example.com", "HTTPS://example.com", "custom+scheme:page", "about:blank"])(
      "suppresses workspace suggestions for %s",
      (query) => {
        expect(
          rowIds(query, [
            candidate("tool", "launch-action", query),
            candidate("page", "content", query),
          ]),
        ).toEqual(["typed"]);
      },
    );

    test("lists an empty address's own suggestions in order and caps a query at eight without dropping the typed row", () => {
      const tools = Array.from({ length: 12 }, (_, i) =>
        candidate(`tool-${i}`, "launch-action", `Tool ${i}`),
      );
      expect(
        rowIds("  ", [
          candidate("recent-2", "content", "B"),
          candidate("recent-1", "content", "A"),
        ]),
      ).toEqual(["recent-2", "recent-1"]);
      expect(rowIds("tool", tools)).toEqual([
        "tool-0",
        "tool-1",
        "tool-2",
        "tool-3",
        "tool-4",
        "tool-5",
        "tool-6",
        "typed",
      ]);
    });
  });
});

describe("Browser tab favicon state", () => {
  test("maps the navigation lifecycle onto the three production phases", () => {
    expect(resolveBrowserTabFaviconPhase(true, true)).toBe("spinner-only");
    expect(resolveBrowserTabFaviconPhase(true, false)).toBe("loading-favicon");
    expect(resolveBrowserTabFaviconPhase(false, false)).toBe("settled");
  });

  test("pins the last viable favicon until the completion transition ends", () => {
    const settled = createBrowserTabFaviconState({
      faviconUrl: "https://example.com/old.ico",
      isLoading: false,
      isWaitingForResponse: false,
      reduceMotion: false,
    });
    const loading = reconcileBrowserTabFaviconState(settled, {
      faviconUrl: "https://example.com/old.ico",
      isLoading: true,
      isWaitingForResponse: false,
      reduceMotion: false,
    });
    const finished = reconcileBrowserTabFaviconState(loading, {
      faviconUrl: undefined,
      isLoading: false,
      isWaitingForResponse: false,
      reduceMotion: false,
    });

    expect(finished.pinnedCompletionFaviconUrl).toBe("https://example.com/old.ico");
    expect(finished.skipCompletionTransition).toBe(false);
  });

  test("settles immediately when reduced motion is active", () => {
    const loading = createBrowserTabFaviconState({
      faviconUrl: "https://example.com/favicon.ico",
      isLoading: true,
      isWaitingForResponse: false,
      reduceMotion: false,
    });
    const finished = reconcileBrowserTabFaviconState(loading, {
      faviconUrl: "https://example.com/favicon.ico",
      isLoading: false,
      isWaitingForResponse: false,
      reduceMotion: true,
    });

    expect(finished.pinnedCompletionFaviconUrl).toBe(null);
    expect(finished.skipCompletionTransition).toBe(true);
  });

  test("clears a failed favicon when navigation supplies a new URL", () => {
    const failed = {
      ...createBrowserTabFaviconState({
        faviconUrl: "https://example.com/broken.ico",
        isLoading: false,
        isWaitingForResponse: false,
        reduceMotion: false,
      }),
      failedFaviconUrl: "https://example.com/broken.ico",
    };
    const next = reconcileBrowserTabFaviconState(failed, {
      faviconUrl: "https://example.com/healthy.ico",
      isLoading: true,
      isWaitingForResponse: true,
      reduceMotion: false,
    });

    expect(next.failedFaviconUrl).toBe(null);
  });
});
