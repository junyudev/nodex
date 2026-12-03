import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type {
  LibraryImportOutlineNode,
  LibraryImportSummary,
} from "../../../shared/library-import";
import {
  NO_LIBRARY_IMPORT_CHOICES,
  initiallyExpanded,
  libraryImportOptions,
  libraryImportReviewRows,
  libraryImportSelectionTotals,
  withIncluded,
  withMode,
} from "./library-import-model";
import { createLibraryImportOwner, type LibraryImportRuntime } from "./library-import-owner";

const node = (
  key: string,
  overrides: Partial<LibraryImportOutlineNode> = {},
): LibraryImportOutlineNode => ({
  key,
  title: key.split("/").at(-1) || "Vault",
  kind: key === "" ? "root" : "folder",
  pages: 2,
  files: 1,
  mode: "pages",
  database: null,
  skippedByDefault: false,
  children: [],
  ...overrides,
});

const books = node("Books", {
  pages: 6,
  database: {
    keepsFolderPage: false,
    tracksWork: true,
    properties: [
      { name: "Author", kind: "text" },
      { name: "Status", kind: "status" },
    ],
  },
});
const templates = node("Templates", { pages: 3, skippedByDefault: true });
const archive = node("Projects/Archive", { pages: 4 });
const projects = node("Projects", {
  database: { keepsFolderPage: true, tracksWork: false, properties: [] },
  children: [archive],
});
const root = node("", { pages: 1, files: 0, children: [books, projects, templates] });

describe("review choices", () => {
  test("send only what differs from the outline, and every container left out", () => {
    expect(libraryImportOptions(root, NO_LIBRARY_IMPORT_CHOICES)).toEqual({
      modes: {},
      skipped: ["Templates"],
    });

    let choices = withMode(NO_LIBRARY_IMPORT_CHOICES, books, "database");
    choices = withIncluded(choices, templates, true);
    choices = withIncluded(choices, projects, false);
    expect(libraryImportOptions(root, choices)).toEqual({
      modes: { Books: "database" },
      skipped: ["Projects"],
    });

    // Choosing a container's default again forgets the override.
    choices = withMode(choices, books, "pages");
    choices = withIncluded(choices, templates, false);
    expect(choices.modes.size).toBe(0);
    expect(choices.included.has("Templates")).toBe(false);
  });

  test("count what will be created: container Pages, Database rows and files", () => {
    expect(libraryImportSelectionTotals(root, NO_LIBRARY_IMPORT_CHOICES)).toEqual({
      // root 1+1, Books 6+1, Projects 2+1, Archive 4+1
      pages: 17,
      databases: 0,
      files: 3,
    });
    const asDatabase = withMode(NO_LIBRARY_IMPORT_CHOICES, books, "database");
    expect(libraryImportSelectionTotals(root, asDatabase)).toEqual({
      pages: 16,
      databases: 1,
      files: 3,
    });
    const bothAsDatabases = withMode(asDatabase, projects, "database");
    expect(libraryImportSelectionTotals(root, bothAsDatabases)).toEqual({
      pages: 16,
      databases: 2,
      files: 3,
    });
  });

  test("a root Database sits inside the import Page in review", () => {
    const reading = node("Reading", {
      kind: "root",
      mode: "database",
      database: books.database,
      pages: 2,
      files: 0,
    });

    expect(libraryImportSelectionTotals(reading, NO_LIBRARY_IMPORT_CHOICES)).toEqual({
      pages: 3,
      databases: 1,
      files: 0,
    });
    const asPages = withMode(NO_LIBRARY_IMPORT_CHOICES, reading, "pages");
    expect(libraryImportOptions(reading, asPages)).toEqual({
      modes: { Reading: "pages" },
      skipped: [],
    });
    expect(libraryImportSelectionTotals(reading, asPages)).toEqual({
      pages: 3,
      databases: 0,
      files: 0,
    });
  });

  test("a container left out hides its choices without forgetting them", () => {
    const choices = withIncluded(NO_LIBRARY_IMPORT_CHOICES, projects, false);
    const rows = libraryImportReviewRows(root, new Set(["Projects"]), choices);
    const archiveRow = rows.find((row) => row.node.key === "Projects/Archive");
    expect(archiveRow).toMatchObject({ included: false, inheritedSkip: true, depth: 2 });
    expect(rows.find((row) => row.node.key === "Templates")).toMatchObject({
      included: false,
      inheritedSkip: false,
    });
  });

  test("open whole levels while the review stays about a dozen rows", () => {
    expect(initiallyExpanded(root)).toEqual(new Set(["Projects"]));
    const wide = node("", {
      children: Array.from({ length: 6 }, (_, index) =>
        node(`F${index}`, { children: [node(`F${index}/a`), node(`F${index}/b`)] }),
      ),
    });
    expect(initiallyExpanded(wide)).toEqual(new Set());
  });
});

const summary = (
  importId: string,
  state: LibraryImportSummary["state"],
  createdAt = "2026-11-29T10:00:00Z",
): LibraryImportSummary => ({
  importId,
  kind: "obsidian",
  sourceName: "Vault",
  sourcePath: "/Users/me/Vault",
  destination: { kind: "library" },
  state,
  rootPageId: state === "planning" ? null : "root",
  progress: {
    total: 10,
    done: state === "completed" ? 10 : 3,
    failed: 0,
    pages: 3,
    databases: 0,
    files: 0,
  },
  error: null,
  createdAt,
  updatedAt: createdAt,
  finishedAt: null,
});

describe("import owner", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("announces an import this window started once, when it settles", async () => {
    vi.useFakeTimers();
    let listed: LibraryImportSummary[] = [];
    const runtime: LibraryImportRuntime = {
      pickSource: async () => null,
      preview: async () => ({ ok: false, code: "not_found", message: "" }),
      start: async () => summary("a", "planning"),
      list: async () => listed,
      read: async (importId) => ({
        summary: summary(importId, "completed"),
        notices: [],
        failures: [],
      }),
      cancel: async (importId) => summary(importId, "canceled"),
      retry: async (importId) => summary(importId, "running"),
    };
    const owner = createLibraryImportOwner({ runtime, pollMs: 50 });
    const settled = vi.fn();
    owner.onSettled(settled);

    await owner.start({
      sourcePath: "/Users/me/Vault",
      kind: "obsidian",
      destination: { kind: "library" },
      options: { modes: {}, skipped: [] },
    });
    expect(owner.getSnapshot().imports.map(({ importId }) => importId)).toEqual(["a"]);

    // Another window's import settling is not this window's to announce.
    listed = [summary("a", "running"), summary("b", "completed", "2026-11-28T10:00:00Z")];
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).not.toHaveBeenCalled();

    listed = [summary("a", "completed"), summary("b", "completed", "2026-11-28T10:00:00Z")];
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled.mock.calls[0]![0]).toMatchObject({ importId: "a", state: "completed" });
    expect(owner.getSnapshot().details.get("a")?.summary.state).toBe("completed");

    // Nothing is active, so polling stops.
    const list = vi.spyOn(runtime, "list");
    await vi.advanceTimersByTimeAsync(500);
    expect(list).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
  });
});
