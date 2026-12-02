import type { PageSearchInput, PageSearchSnapshot } from "../../../shared/types";
import type { FindRequest, FindPhase } from "../../../shared/find";
import { findFixture, pageFindHit, chatFindHit } from "../../test/find-fixture";
import type { Project } from "@/lib/types";
import { createFileSearchFixture } from "../../test/file-search-fixture";
import { installWindowApi } from "../../test/browser-globals";
import { afterEach, describe, expect, vi, test } from "vite-plus/test";
import { createElement, createRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { NodexModalHost } from "@/lib/modal-registry";
import type {
  CommandPalettePage,
  CommandPaletteCommand,
  CommandPaletteChat,
  CommandMenuMode,
} from "@/lib/command-palette";
import {
  buildCommandPaletteCommands,
  OPEN_DB_VIEW_TAB_COMMAND_ID,
  type CommandPaletteShellCommandContext,
  type CommandPaletteShellCommandHandlers,
} from "@/lib/command-palette-commands";
import type { DatabasePageSummary, PageSearchResult } from "@/lib/types";
import { plainTextToPortableRichText } from "../../../shared/block-documents/portable-rich-text";
import type { CommandPalettePageSearchBatch } from "../../lib/command-palette-page-results";
import type {
  ChatCatalogEntry,
  ChatMessageSearchResult,
  ChatSearchInput,
  ChatSearchMatch,
  ChatSearchResult,
} from "../../../shared/chat-search";
import { openNodexMenu, settleAsyncRender, textContent } from "../../test/dom";
import { renderWithAppMaitai as render } from "../../test/app-maitai";
import { createCommandKeymapState } from "../../../shared/command-keybindings";
import {
  RENAME_THREAD_COMMAND_ID,
  TOGGLE_SIDEBAR_COMMAND_ID,
} from "../../../shared/window-navigation";
import {
  TOGGLE_BOTTOM_PANEL_COMMAND_ID,
  TOGGLE_FULL_VIEW_COMMAND_ID,
} from "../../../shared/workbench-commands";
import { DEFAULT_PROJECT_APPEARANCE } from "../../../shared/project-appearance";
import type { CommandPaletteWorkspaceSelection } from "@/lib/command-palette-workspace-selection";
import { CommandPaletteSurface, type CommandPaletteSurfaceHandle } from "./command-palette-surface";

vi.mock("@/lib/members-runtime", () => ({
  useMembers: () => ({ data: [{ id: "Alex", display_name: "Alex", lifecycle: "active" }] }),
}));
vi.mock("@/lib/use-agent-runtime-providers", () => ({
  useAgentRuntimeProviders: () => ({ data: [] }),
}));

vi.mock("./threads-icon", () => ({
  ThreadsIcon: ({ className }: { className?: string }) => createElement("span", { className }, "T"),
}));

// Main answers chat searches with these empty shapes unless a test mocks them.
async function invokeQueryDefault(channel: unknown): Promise<unknown> {
  if (channel === "chats:search") return { matches: [], complete: true } satisfies ChatSearchResult;
  if (channel === "chats:search-messages") {
    return { matches: [], truncated: false, sources: [] } satisfies ChatMessageSearchResult;
  }
  return [];
}

const apiMock: {
  invokeImplementation: (...args: unknown[]) => Promise<unknown>;
  searchPages: ReturnType<typeof vi.fn<(input: PageSearchInput) => Promise<PageSearchSnapshot>>>;
} = vi.hoisted(() => ({
  invokeImplementation: async (channel: unknown) => {
    if (channel === "chats:search") return { matches: [], complete: true };
    if (channel === "chats:search-messages") return { matches: [], truncated: false, sources: [] };
    return [];
  },
  searchPages: vi.fn<(input: PageSearchInput) => Promise<PageSearchSnapshot>>(async () => ({
    libraryId: "palette-test-library",
    storeEpoch: "palette-test-epoch",
    commitSeq: 0,
    results: [],
  })),
}));

vi.mock("../../lib/api", () => ({
  searchPages: apiMock.searchPages,
  subscribeLibraryChanges: () => () => undefined,
}));

vi.mock("../../lib/renderer-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/renderer-command")>()),
  invokeRendererQuery: async (channel: string, ...args: unknown[]) => {
    if (channel !== "find:search") return apiMock.invokeImplementation(channel, ...args);
    const custom = await apiMock.invokeImplementation(channel, ...args);
    if (custom && typeof custom === "object" && "hits" in custom) return custom;
    const [request, phase] = args as [FindRequest, FindPhase];
    const input = { query: request.query, limit: request.limit };
    const pages = request.kinds.includes("page")
      ? await apiMock
          .searchPages({
            ...input,
            projectFilterIds:
              request.place.kind === "project" ? [request.place.projectId] : undefined,
          })
          .catch(() => null)
      : null;
    const catalog = request.kinds.includes("chat")
      ? ((await apiMock.invokeImplementation("chats:search", input)) as ChatSearchResult)
      : null;
    const messages =
      catalog && phase === "complete"
        ? ((await apiMock.invokeImplementation(
            "chats:search-messages",
            input,
          )) as ChatMessageSearchResult)
        : null;
    return findFixture(
      phase,
      [
        ...(pages?.results ?? []).map(pageFindHit),
        ...(catalog?.matches ?? []).map(chatFindHit),
        ...(messages?.matches ?? []).map(chatFindHit),
      ],
      {
        coverage: [
          ...(request.kinds.includes("page")
            ? [
                {
                  source: "pages" as const,
                  state: pages
                    ? (pages.coverage ?? ("complete" as const))
                    : ("unavailable" as const),
                  truncated: pages?.truncated,
                },
              ]
            : []),
          ...(messages?.sources ?? []),
        ],
      },
    );
  },
}));

function makeCommandContext(
  overrides: Partial<CommandPaletteShellCommandContext> = {},
): CommandPaletteShellCommandContext {
  return {
    canGoBack: true,
    canGoForward: true,
    canStartNewChat: true,
    canStartNewChatInProject: true,
    canCreatePage: true,
    hasActiveSession: true,
    activeSessionPinned: false,
    activeSessionCanManage: true,
    activeSessionUnread: false,
    activeSessionSettled: false,
    activeSessionSnoozed: false,
    snoozeOptions: [],
    now: new Date(2026, 10, 4, 14, 0),
    hasAttachedThread: true,
    canExportConversationMarkdown: true,
    panelActionAvailability: {
      agents: false,
      db_view: true,
      page_stage: true,
      canvas_stage: true,
      terminal: true,
      browser: true,
      review: true,
      files: true,
      side_chat: true,
      new_page: true,
    },
    canOpenSessionInNewWindow: true,
    isMac: true,
    ...overrides,
  };
}

describe("buildCommandPaletteCommands", () => {
  test("offers skill reload only when the selected conversation has a discovery action", () => {
    const commands = (canReloadSkills?: boolean) =>
      buildCommandPaletteCommands(makeCommandContext({ canReloadSkills })).filter(
        (command) => command.id === "forceReloadSkills",
      );
    expect(commands(true)).toHaveLength(1);
    expect(commands(true)[0]?.disabled).not.toBe(true);
    expect(commands(false)).toEqual([]);
    expect(commands()).toEqual([]);
  });

  test("offers Capture to Inbox everywhere and New page only where a Page can live", () => {
    const commands = (context: Partial<CommandPaletteShellCommandContext> = {}) =>
      buildCommandPaletteCommands(makeCommandContext(context));
    const capture = commands().find((command) => command.id === "captureToInbox");
    expect(capture?.shortcut).toBe("C");
    expect(Boolean(capture?.disabled)).toBe(false);

    expect(Boolean(commands().find((command) => command.id === "newPage")?.disabled)).toBe(false);
    const nowhere = commands({ canCreatePage: false }).find((command) => command.id === "newPage");
    expect(nowhere?.disabled).toBe(true);
    expect(nowhere?.disabledReason).toBe("Open a chat, Project, or Space");
  });

  test("labels the toggleSidebar command with the shortcut that works everywhere", async () => {
    const commands = buildCommandPaletteCommands(makeCommandContext());
    const sidebarCommand = commands.find((command) => command.id === TOGGLE_SIDEBAR_COMMAND_ID);

    expect(sidebarCommand?.title).toBe("Toggle sidebar");
    expect(sidebarCommand?.shortcut).toBe("⇧⌘S");
  });

  test.each([true, false])("full view follows Session availability (%s)", (hasActiveSession) => {
    const commands = buildCommandPaletteCommands(makeCommandContext({ hasActiveSession }));
    const fullView = commands.find((command) => command.id === TOGGLE_FULL_VIEW_COMMAND_ID);
    const sidePanel = commands.find((command) => command.id === "toggleSidePanel");
    expect(fullView?.title).toBe("Toggle full view");
    expect(fullView?.shortcut).toBe("⇧⌘F");
    expect(fullView?.disabled).toBe(!hasActiveSession);
    expect(fullView?.disabled).toBe(sidePanel?.disabled);
  });

  test.each([
    ["macOS", ["CmdOrCtrl+Alt+F"], "⌥⌘F"],
    ["windows", ["CmdOrCtrl+Shift+F"], "Ctrl+Shift+F"],
    ["macOS", [], undefined],
  ] as const)("full-view palette labels reflect the %s keymap", (platform, bindings, label) => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        commandKeymapState: createCommandKeymapState({ toggleFullView: [...bindings] }, platform),
      }),
    );
    expect(commands.find((command) => command.id === TOGGLE_FULL_VIEW_COMMAND_ID)?.shortcut).toBe(
      label,
    );
  });

  test("includes find as a real shell command", () => {
    const commands = buildCommandPaletteCommands(makeCommandContext());
    const findCommand = commands.find((command) => command.id === "findInThread");

    expect(findCommand?.title).toBe("Find");
    expect(Boolean(findCommand?.disabled)).toBe(false);
  });

  test("includes Manage automations as a real shell command", () => {
    const commands = buildCommandPaletteCommands(makeCommandContext());
    const manageTasksCommand = commands.find((command) => command.id === "manageTasks");

    expect(manageTasksCommand?.title).toBe("Manage automations");
    expect(Boolean(manageTasksCommand?.disabled)).toBe(false);
  });

  test("includes Process Manager as a real shell command", () => {
    const commands = buildCommandPaletteCommands(makeCommandContext());
    const processManagerCommand = commands.find((command) => command.id === "openProcessManager");

    expect(processManagerCommand?.title).toBe("Process Manager");
    expect(processManagerCommand?.shortcut).toBe("⌃⌥M");
    expect(Boolean(processManagerCommand?.disabled)).toBe(false);
  });

  test("omits legacy stage and DB view-switch commands", () => {
    const commands = buildCommandPaletteCommands(makeCommandContext());
    const ids = commands.map((command) => command.id).join(",");

    expect(ids.includes("focus-views-stage")).toBe(false);
    expect(ids.includes("focus-pages-stage")).toBe(false);
    expect(ids.includes("focus-threads-stage")).toBe(false);
    expect(ids.includes("focus-diff-stage")).toBe(false);
    expect(ids.includes("view-board")).toBe(false);
    expect(ids.includes("view-list")).toBe(false);
    expect(ids.includes("view-toggle-list")).toBe(false);
    expect(ids.includes("view-canvas")).toBe(false);
    expect(ids.includes("view-calendar")).toBe(false);
    expect(ids.includes("open-project-picker")).toBe(false);
    expect(ids.includes("search-current-project")).toBe(false);
  });

  test("uses custom command-keymap labels for shell commands", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        commandKeymapState: createCommandKeymapState(
          {
            toggleSidebar: ["CmdOrCtrl+Alt+B"],
          },
          "macOS",
        ),
      }),
    );
    const sidebarCommand = commands.find((command) => command.id === TOGGLE_SIDEBAR_COMMAND_ID);

    expect(sidebarCommand?.shortcut).toBe("⌥⌘B");
  });

  test("omits the shortcut label when a shell command is explicitly unassigned", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        commandKeymapState: createCommandKeymapState(
          {
            [TOGGLE_BOTTOM_PANEL_COMMAND_ID]: [],
          },
          "macOS",
        ),
      }),
    );
    const bottomPanelCommand = commands.find(
      (command) => command.id === TOGGLE_BOTTOM_PANEL_COMMAND_ID,
    );

    expect(bottomPanelCommand?.shortcut).toBeUndefined();
  });

  test("disables unavailable session and side-chat commands", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        hasActiveSession: false,
        hasAttachedThread: false,
        panelActionAvailability: {
          agents: false,
          db_view: false,
          page_stage: false,
          canvas_stage: false,
          terminal: false,
          browser: false,
          review: false,
          files: false,
          side_chat: false,
          new_page: false,
        },
      }),
    );
    const renameCommand = commands.find((command) => command.id === RENAME_THREAD_COMMAND_ID);
    const archiveCommand = commands.find((command) => command.id === "archiveThread");
    const sideChatCommand = commands.find((command) => command.id === "openSideChat");
    const dbViewCommand = commands.find((command) => command.id === OPEN_DB_VIEW_TAB_COMMAND_ID);

    expect(renameCommand?.disabled).toBe(true);
    expect(archiveCommand?.disabled).toBe(true);
    expect(sideChatCommand?.disabled).toBe(true);
    expect(dbViewCommand?.disabled).toBe(true);
  });

  test("keeps general New chat available without an active Project", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        canStartNewChat: true,
        canStartNewChatInProject: false,
      }),
    );

    expect(commands.find((command) => command.id === "newThread")?.disabled).toBe(false);
    expect(commands.find((command) => command.id === "newThreadInProject")?.disabled).toBe(true);
  });

  test("keeps Codex transcript export unavailable for another attached backend", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        hasAttachedThread: true,
        canExportConversationMarkdown: false,
      }),
    );

    expect(commands.find((command) => command.id === "copyConversationMarkdown")).toBeUndefined();
  });

  test("uses the shared panel eligibility for attached projectless chats", () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        panelActionAvailability: {
          agents: false,
          db_view: false,
          page_stage: false,
          canvas_stage: false,
          terminal: true,
          browser: true,
          review: false,
          files: false,
          side_chat: true,
          new_page: true,
        },
      }),
    );

    const disabledById = Object.fromEntries(
      commands.map((command) => [command.id, command.disabled]),
    );
    expect(disabledById.openSideChat).toBe(false);
    expect(disabledById.openBrowserTab).toBe(false);
    expect(disabledById.toggleTerminal).toBe(false);
    expect(disabledById.toggleFileTreePanel).toBe(true);
    expect(disabledById.openReviewTab).toBe(true);
    expect(disabledById.openDbViewTab).toBe(true);
  });
});

function makePage(overrides: Partial<DatabasePageSummary> = {}): DatabasePageSummary {
  const descriptionPreview =
    overrides.descriptionPreview ?? "Rebuild the fuzzy search indxer for the palette.";
  const title = overrides.title ?? "Misc task";
  return {
    id: overrides.id ?? "page-1",
    pageKey: overrides.pageKey ?? null,
    title,
    richTitle: overrides.richTitle ?? plainTextToPortableRichText(title),
    descriptionPreview,
    descriptionLength: overrides.descriptionLength ?? descriptionPreview.length,
    hasDescription: overrides.hasDescription ?? descriptionPreview.length > 0,
    status: overrides.status ?? "doing",
    archived: overrides.archived ?? false,
    priority: overrides.priority,
    estimate: overrides.estimate,
    tags: overrides.tags ?? ["search"],
    dueDate: overrides.dueDate,
    scheduledStart: overrides.scheduledStart,
    scheduledEnd: overrides.scheduledEnd,
    isAllDay: overrides.isAllDay ?? false,
    recurrence: overrides.recurrence,
    reminders: overrides.reminders ?? [],
    scheduleTimezone: overrides.scheduleTimezone,
    assignee: overrides.assignee,
    runInTarget: overrides.runInTarget ?? "localProject",
    runInLocalPath: overrides.runInLocalPath,
    runInBaseBranch: overrides.runInBaseBranch,
    runInWorktreePath: overrides.runInWorktreePath,
    runInEnvironmentPath: overrides.runInEnvironmentPath,
    revision: overrides.revision ?? 1,
    created: overrides.created ?? new Date("2026-03-14T00:00:00.000Z"),
    order: overrides.order ?? 0,
  };
}

function makePalettePage(overrides: Partial<CommandPalettePage> = {}): CommandPalettePage {
  const page = overrides.page ?? makePage();
  return {
    kind: "page",
    id: overrides.id ?? `${overrides.projectId ?? "default"}:${page.id}`,
    projectId: overrides.projectId ?? "default",
    location: overrides.location ?? "Default",
    page,
  };
}

function makeChat(overrides: Partial<ChatCatalogEntry> = {}): ChatCatalogEntry {
  return {
    sessionId: "session-palette",
    threadId: "thr-palette",
    title: "Thread transcript search",
    projectId: "default",
    projectName: "Default",
    cwd: "/tmp/default",
    branch: null,
    pullRequests: [],
    pinned: false,
    pinnedOrder: null,
    unread: false,
    activity: "idle",
    createdAt: 1_781_990_400_000,
    recencyAt: 1_781_990_400_000,
    ...overrides,
  };
}

function chatMatch(
  chat: ChatCatalogEntry,
  overrides: Partial<Omit<ChatSearchMatch, "chat">> = {},
): ChatSearchMatch {
  return { chat, titleRanges: [], hint: null, excerpt: null, ...overrides };
}

afterEach(() => {
  apiMock.invokeImplementation = invokeQueryDefault;
  apiMock.searchPages.mockImplementation(async () => ({
    libraryId: "library",
    storeEpoch: "epoch",
    commitSeq: 0,
    results: [],
  }));
});

/** Routes Main chat queries to the given answers; other queries keep their defaults. */
function mockChatQueries({
  search = () => ({ matches: [], complete: true }),
  messages = () => ({ matches: [], truncated: false, sources: [] }),
}: {
  search?: (input: ChatSearchInput) => ChatSearchResult | Promise<ChatSearchResult>;
  messages?: (input: {
    query: string;
    limit: number;
  }) => ChatMessageSearchResult | Promise<ChatMessageSearchResult>;
}): void {
  apiMock.invokeImplementation = async (channel: unknown, input: unknown) => {
    if (channel === "chats:search") return search(input as ChatSearchInput);
    if (channel === "chats:search-messages") {
      return messages(input as { query: string; limit: number });
    }
    return invokeQueryDefault(channel);
  };
}

/** Main returns at most `limit` of these catalog matches for every query. */
function mockChatCatalog(matches: readonly ChatSearchMatch[]): void {
  mockChatQueries({
    search: (input) => ({ matches: matches.slice(0, input.limit), complete: true }),
  });
}

function makePaletteCommand(overrides: Partial<CommandPaletteCommand> = {}): CommandPaletteCommand {
  return {
    kind: "command",
    id: overrides.id ?? "settings",
    group: overrides.group ?? "Configure",
    title: overrides.title ?? "Settings",
    subtitle: overrides.subtitle ?? "Open settings",
    keywords: overrides.keywords ?? ["settings"],
    shortcut: overrides.shortcut,
    active: overrides.active,
    disabled: overrides.disabled,
    disabledReason: overrides.disabledReason,
    priority: overrides.priority ?? 100,
  };
}

function makePageSearchBatch(
  overrides: Partial<CommandPalettePageSearchBatch> = {},
): CommandPalettePageSearchBatch {
  return {
    query: overrides.query ?? "page",
    scopeKey: overrides.scopeKey ?? "library",
    results: overrides.results ?? [],
    truncated: overrides.truncated,
    coverage: overrides.coverage,
    status: overrides.status ?? "success",
    error: overrides.error ?? null,
  };
}

function makePageSearchResult(
  item: CommandPalettePage,
  overrides: Partial<PageSearchResult> = {},
): PageSearchResult {
  const page = item.page as DatabasePageSummary;
  return {
    projectId: item.projectId,
    pageId: page.id,
    pageKey: page.pageKey,
    title: page.title,
    status: { optionId: page.status, label: page.status },
    priority: page.priority ?? null,
    tags: page.tags.map((label) => ({
      dataSourceId: `source:${item.projectId}`,
      propertyId: "tags",
      optionId: label,
      label,
    })),
    assignee: page.assignee ?? null,
    locationLabel: item.location,
    titleParts: [],
    excerpt: page.descriptionPreview || null,
    excerptParts: page.descriptionPreview
      ? [{ text: page.descriptionPreview, highlighted: false }]
      : [],
    matches: [],
    updatedAt: "2026-08-17T00:00:00.000Z",
    ...overrides,
  };
}

test.each([
  [
    "Instructions",
    "concrete verification",
    "Verify one outcome",
    { kind: "instruction", instructionId: "review" },
  ],
  [
    "Instructions",
    "AGENTS.md",
    "AGENTS.md",
    { kind: "instruction_file", fileId: "project-agent-file", path: "/work/AGENTS.md" },
  ],
  [
    "Skills",
    "Run audits",
    "Run audits",
    { kind: "skill", skillId: "audit", manifestPath: "/work/audit/SKILL.md" },
  ],
] as const)(
  "opens a %s result through Customize when searching for %s",
  async (group, query, title, item) => {
    const { CommandPalette } = await import("./command-palette");
    const { CustomizeItemOpenerContext } = await import("./customize-item-opener-context");
    const open = vi.fn();
    const view = render(
      <CustomizeItemOpenerContext value={open}>
        <CommandPalette
          open
          openTriggerTick={0}
          initialMode="actions"
          initialQuery={query}
          projects={[]}
          activeProjectId={null}
          recentPageSessions={[]}
          commandContext={makeCommandContext()}
          commandHandlers={{} as CommandPaletteShellCommandHandlers}
          onSnooze={() => undefined}
          customizeResults={[
            {
              item,
              title,
              ...(item.kind === "instruction"
                ? { description: "Require concrete verification" }
                : {}),
              ...(item.kind === "instruction_file" ? { subtitle: "/work/AGENTS.md" } : {}),
            },
          ]}
          onOpenChange={() => undefined}
          onOpenPage={() => undefined}
          onOpenChat={() => undefined}
        />
      </CustomizeItemOpenerContext>,
    );
    const section = await view.findByRole("group", { name: group });
    expect(within(section).getByRole("option", { selected: true })).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(view.getByRole("combobox"), { key: "Enter" });
    });
    expect(open).toHaveBeenCalledExactlyOnceWith(item, { title });
  },
);

describe("CommandPaletteSurface", () => {
  test.each(["root", "pages"] as const)(
    "lists and opens a Library body hit in %s without Projects",
    async (mode) => {
      const { CommandPalette } = await import("./command-palette");
      const revealMatch = {
        source: "body" as const,
        quality: "exact" as const,
        blockId: "library-block",
        blockType: "paragraph",
        parts: [{ text: "Library needle", highlighted: true }],
      };
      apiMock.searchPages.mockResolvedValue({
        libraryId: "library",
        storeEpoch: "epoch",
        commitSeq: 1,
        results: [
          makePageSearchResult(makePalettePage(), {
            projectId: null,
            pageId: "library-page",
            title: "Library notes",
            status: null,
            locationLabel: "Pages / Parent",
            matches: [revealMatch],
          }),
        ],
      });
      const onOpenPage = vi.fn();
      const view = render(
        <CommandPalette
          open
          openTriggerTick={0}
          initialMode={mode}
          initialQuery="Library needle"
          projects={[]}
          activeProjectId={null}
          recentPageSessions={[]}
          commandContext={makeCommandContext()}
          commandHandlers={{} as CommandPaletteShellCommandHandlers}
          onSnooze={() => undefined}
          onOpenChange={() => undefined}
          onOpenPage={onOpenPage}
          onOpenChat={() => undefined}
        />,
      );
      const row = await view.findByRole("option", { name: /Library notes/ });
      expect(row.textContent).toContain("Pages / Parent");
      fireEvent.click(row);
      expect(onOpenPage).toHaveBeenCalledWith(
        null,
        "library-page",
        "Library notes",
        expect.objectContaining({ blockId: "library-block" }),
      );
      expect(apiMock.searchPages).toHaveBeenCalledWith(
        expect.objectContaining({ projectFilterIds: undefined }),
      );
      apiMock.searchPages.mockResolvedValue({
        libraryId: "palette-test-library",
        storeEpoch: "palette-test-epoch",
        commitSeq: 0,
        results: [],
      });
    },
  );
  test("opens a Project's Mod rail view from Navigation", async () => {
    const { CommandPalette } = await import("./command-palette");
    const openView = vi.fn();
    const label = "Field Notes · Review";
    const binding = {
      kind: "global",
      pluginId: "notes@local",
      entryId: "review",
      projectId: "field",
      presentation: {
        pluginName: "Field Notes",
        entryTitle: "Review",
        glyphUrl: "/notes-glyph.svg",
        logoUrl: "/notes-logo.svg",
      },
    } as const;
    const view = render(
      <CommandPalette
        open
        openTriggerTick={0}
        initialMode="actions"
        initialQuery="mod"
        projects={[]}
        activeProjectId="field"
        recentPageSessions={[]}
        commandContext={makeCommandContext()}
        commandHandlers={{} as CommandPaletteShellCommandHandlers}
        modRail={{ entries: [{ id: "mod-view:review", label, binding }], open: openView }}
        onSnooze={() => undefined}
        onOpenChange={() => undefined}
        onOpenPage={() => undefined}
        onOpenChat={() => undefined}
      />,
    );
    const navigation = await view.findByRole("group", { name: "Navigation" });
    const row = within(navigation).getByRole("option", { name: `Go to ${label}` });
    const glyph = Array.from(row.querySelectorAll("span")).find((span) => span.style.maskImage);
    expect(glyph?.style.maskImage).toContain(binding.presentation.glyphUrl);
    await act(async () => fireEvent.click(row));
    expect(openView).toHaveBeenCalledWith(binding, label);
  });

  test("closes on Escape without replacing the live query", async () => {
    const close = vi.fn();
    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode="actions"
        initialQuery="settings"
        commands={[]}
        onChangeMode={() => undefined}
        onRequestClose={close}
        onExecute={() => undefined}
      />,
    );
    await settleAsyncRender();
    const input = view.getByRole("combobox");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Escape" });
      await Promise.resolve();
    });
    expect(close).toHaveBeenCalledOnce();
    expect(input).toHaveProperty("value", "settings");
  });

  test("preserves the query and input focus when switching scopes by click or Tab", async () => {
    function Harness() {
      const [mode, setMode] = useState<CommandMenuMode>("root");
      return (
        <CommandPaletteSurface
          open
          openTriggerTick={1}
          mode={mode}
          initialQuery="settings"
          commands={[makePaletteCommand()]}
          onChangeMode={setMode}
          onRequestClose={() => undefined}
          onExecute={() => undefined}
        />
      );
    }
    const view = render(<Harness />);
    const input = view.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    await act(async () => {
      fireEvent.mouseDown(view.getByRole("tab", { name: "Actions" }));
      fireEvent.click(view.getByRole("tab", { name: "Actions" }));
      await Promise.resolve();
    });
    expect(view.getByRole("tab", { name: "Actions" }).getAttribute("aria-selected")).toBe("true");
    expect(input).toHaveProperty("value", "settings");
    expect(document.activeElement).toBe(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Tab" });
      await Promise.resolve();
    });
    expect(view.getByRole("tab", { name: "Chats" }).getAttribute("aria-selected")).toBe("true");
    expect(input).toHaveProperty("value", "settings");
    expect(document.activeElement).toBe(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
      await Promise.resolve();
    });
    expect(view.getByRole("tab", { name: "Actions" }).getAttribute("aria-selected")).toBe("true");
    expect(input).toHaveProperty("value", "settings");
    expect(document.activeElement).toBe(input);
    expect(view.queryByRole("tab", { name: "Files" })).not.toBeNull();
    expect(view.queryByRole("tab", { name: "Text" })).not.toBeNull();
    await act(async () => {
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
        expect(fireEvent.keyDown(input, { key: "Tab", ...modifier })).toBe(true);
      }
      await Promise.resolve();
    });
    expect(view.getByRole("tab", { name: "Actions" }).getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      fireEvent.keyDown(input, { key: "F6" });
      await Promise.resolve();
    });
    const activeScope = view.getByRole("tab", { name: "Actions" });
    expect(document.activeElement).toBe(activeScope);
    await act(async () => {
      fireEvent.keyDown(activeScope, { key: "F6" });
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(input);
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Pages" }));
      await Promise.resolve();
    });
    const filter = view.getByRole("button", { name: "Everywhere" });
    await act(async () => {
      fireEvent.keyDown(input, { key: "F6" });
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(filter);
    await act(async () => {
      fireEvent.keyDown(filter, { key: "F6" });
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(input);
  });

  test("leaves IME acceptance and navigation with the composition owner", async () => {
    const surfaceRef = createRef<CommandPaletteSurfaceHandle>();
    const execute = vi.fn();
    const changeMode = vi.fn();
    const close = vi.fn();
    const view = render(
      <CommandPaletteSurface
        ref={surfaceRef}
        open
        openTriggerTick={1}
        mode="actions"
        commands={[makePaletteCommand(), makePaletteCommand({ id: "other", title: "Other" })]}
        onChangeMode={changeMode}
        onRequestClose={close}
        onExecute={execute}
      />,
    );
    await settleAsyncRender();
    const input = view.getByRole("combobox");
    const selected = input.getAttribute("aria-activedescendant");
    await act(async () => {
      fireEvent.compositionStart(input);
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.keyDown(input, { key: "Tab" });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Escape" });
      await Promise.resolve();
    });
    expect(surfaceRef.current?.isComposing()).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(selected);
    await act(async () => {
      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
      fireEvent.keyDown(input, { key: "Tab", keyCode: 229 });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      fireEvent.keyDown(input, { key: "Tab", isComposing: true });
      await Promise.resolve();
    });
    expect(surfaceRef.current?.isComposing()).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(changeMode).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  test("opens All with quick actions and recent content, and Actions with the complete catalog", async () => {
    const pages = Array.from({ length: 8 }, (_, index) =>
      makePalettePage({
        id: `default:recent-page-${index}`,
        page: makePage({ id: `recent-page-${index}`, title: `Recent page ${index}` }),
      }),
    );
    mockChatCatalog(
      Array.from({ length: 8 }, (_, index) =>
        chatMatch(makeChat({ sessionId: `recent-${index}`, title: `Recent chat ${index}` })),
      ),
    );
    function Harness() {
      const [mode, setMode] = useState<CommandMenuMode>("root");
      return (
        <CommandPaletteSurface
          open
          openTriggerTick={1}
          mode={mode}
          commands={[
            makePaletteCommand({ id: "newThread", title: "New chat" }),
            makePaletteCommand({ id: "openFolder", title: "Open folder" }),
            makePaletteCommand(),
          ]}
          pages={pages}
          pageSearchBatch={makePageSearchBatch({
            query: "",
            results: pages.map((page) => makePageSearchResult(page)),
          })}
          onChangeMode={setMode}
          onRequestClose={() => undefined}
          onExecute={() => undefined}
        />
      );
    }
    const view = render(<Harness />);
    await settleAsyncRender();
    expect(view.getByRole("group", { name: "Quick actions" })).toBeTruthy();
    expect(view.getByRole("option", { name: "New chat" })).toBeTruthy();
    expect(view.getByRole("option", { name: "Open folder" })).toBeTruthy();
    expect(view.queryByRole("option", { name: "Settings" })).toBeNull();
    expect(view.getAllByRole("option", { name: /Recent chat/u })).toHaveLength(5);
    expect(view.getAllByRole("option", { name: /Recent page/u })).toHaveLength(5);
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Actions" }));
      await Promise.resolve();
    });
    expect(view.getAllByRole("option")).toHaveLength(3);
    expect(view.getByRole("option", { name: "Settings" })).toBeTruthy();
    expect(view.queryByRole("option", { name: /Recent/u })).toBeNull();
  });

  test("expands a discovery section without closing, losing the query, or moving selection", async () => {
    const pages = Array.from({ length: 12 }, (_, index) =>
      makePalettePage({
        id: `default:page-${index}`,
        page: makePage({ id: `page-${index}`, title: `Page result ${index}` }),
      }),
    );
    const close = vi.fn();
    const execute = vi.fn();
    function Harness() {
      const [mode, setMode] = useState<CommandMenuMode>("root");
      return (
        <CommandPaletteSurface
          open
          openTriggerTick={1}
          mode={mode}
          initialQuery="page"
          commands={[]}
          pages={pages}
          pageSearchBatch={makePageSearchBatch({
            results: pages.map((page) => makePageSearchResult(page)),
          })}
          onChangeMode={setMode}
          onRequestClose={close}
          onExecute={execute}
        />
      );
    }
    const view = render(<Harness />);
    await settleAsyncRender();
    const input = view.getByRole("combobox");
    expect(view.getAllByRole("option", { name: /Page result/u })).toHaveLength(5);
    await act(async () => {
      fireEvent.keyDown(input, { key: "End" });
      await Promise.resolve();
    });
    const more = view.getByRole("option", { name: "Show more" });
    expect(input.getAttribute("aria-activedescendant")).toBe(more.id);
    const insertionId = more.id;
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(view.getAllByRole("option", { name: /Page result/u })).toHaveLength(10);
    expect(input).toHaveProperty("value", "page");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-activedescendant")).toBe(insertionId);
    expect(view.getByRole("option", { name: /Page result 5/u }).id).toBe(insertionId);
    const nextMore = view.getByRole("option", { name: "Show more" });
    await act(async () => {
      fireEvent.click(nextMore);
      await Promise.resolve();
    });
    expect(view.getAllByRole("option", { name: /Page result/u })).toHaveLength(12);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: /Page result 10/u }).id,
    );
    expect(view.queryByRole("option", { name: "Show more" })).toBeNull();
    expect(document.activeElement).toBe(input);
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Actions" }));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "All" }));
      await Promise.resolve();
    });
    expect(input).toHaveProperty("value", "page");
    expect(view.getAllByRole("option", { name: /Page result/u })).toHaveLength(5);
    expect(close).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test("opens the top fuzzy description match when the selected result is activated", async () => {
    const executedItems: CommandPalettePage[] = [];
    const closeCalls: number[] = [];
    const pages = [
      makePalettePage({
        page: makePage({
          id: "page-1",
          title: "Misc task",
          descriptionPreview: "Rebuild the fuzzy search indxer for the palette.",
        }),
      }),
    ];
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode="pages"
        initialQuery="search indexer"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "search indexer",
          results: [
            makePageSearchResult(pages[0]!, {
              excerptParts: [
                { text: "Rebuild the fuzzy ", highlighted: false },
                { text: "search indxer", highlighted: true },
                { text: " for the palette.", highlighted: false },
              ],
              matches: [
                {
                  source: "body",
                  quality: "typo",
                  blockId: "block:page-1",
                  blockType: "paragraph",
                  parts: [
                    { text: "Rebuild the fuzzy ", highlighted: false },
                    { text: "search indxer", highlighted: true },
                    { text: " for the palette.", highlighted: false },
                  ],
                },
              ],
            }),
          ],
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => {
          closeCalls.push(1);
        }}
        onExecute={(item) => {
          if (item.kind !== "page") {
            return;
          }
          executedItems.push(item);
        }}
      />,
    );

    await settleAsyncRender();
    const topResult = container.querySelector('button[cmdk-item][data-selected="true"]');

    expect(textContent(container).includes("fuzzy search indxer")).toBe(true);
    expect(topResult).not.toBeNull();
    await act(async () => {
      fireEvent.click(topResult as HTMLElement);
      await Promise.resolve();
    });

    expect(closeCalls.length).toBe(1);
    expect(executedItems.length).toBe(1);
    expect(executedItems[0]?.page.id).toBe("page-1");
  });

  test("root mode searches commands without the legacy > prefix or unrelated Pages", async () => {
    const { container, getByLabelText } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={2}
        mode="root"
        initialQuery="settings"
        commands={[
          makePaletteCommand({
            id: "settings",
            title: "Settings",
            subtitle: "App preferences",
            keywords: ["settings", "preferences"],
          }),
        ]}
        pages={[
          makePalettePage({
            page: makePage({
              id: "page-2",
              title: "Misc task",
              descriptionPreview: "Should not appear while command mode is active.",
            }),
          }),
        ]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    const input = getByLabelText("Command palette search") as HTMLInputElement;
    const resultButtons = Array.from(container.querySelectorAll("button[cmdk-item]"));
    expect(input.value).toBe("settings");
    expect(resultButtons.length).toBe(1);
    expect(textContent(container).includes("Misc task")).toBe(false);
    expect(textContent(container).includes("Settings")).toBe(true);
  });

  test("runs a result with the query that found it in every scope", async () => {
    const execute = vi.fn();
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={3}
        mode="actions"
        initialQuery="Fast mode"
        commands={[
          makePaletteCommand({
            id: "settings:agent",
            group: "Settings",
            title: "Agents",
            subtitle: "",
            keywords: ["settings", "Fast mode"],
          }),
        ]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={execute}
      />,
    );

    await settleAsyncRender();
    const topResult = container.querySelector('button[cmdk-item][data-selected="true"]');
    expect(topResult).not.toBeNull();
    await act(async () => {
      fireEvent.click(topResult as HTMLElement);
      await Promise.resolve();
    });

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "settings:agent" }),
      "Fast mode",
    );
  });

  test("keeps Page search pending instead of flashing a false empty state", async () => {
    const pages = [
      makePalettePage({
        page: makePage({
          id: "unrelated-page",
          title: "Release checklist",
          descriptionPreview: "Prepare the packaged build.",
        }),
      }),
    ];
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={21}
        mode="pages"
        initialQuery="vector clocks"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "previous query",
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(container.querySelector('[role="progressbar"][aria-label="Searching"]')).not.toBeNull();
    expect(textContent(container)).not.toContain("Release checklist");
    expect(textContent(container)).not.toContain("No matching pages");
  });

  test("shows the quiet cutoff notice for the current Page results", async () => {
    const page = makePalettePage({ page: makePage({ id: "indexed", title: "Release handbook" }) });
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={212}
        mode="pages"
        initialQuery="release"
        commands={[]}
        pages={[page]}
        pageSearchBatch={makePageSearchBatch({
          query: "release",
          results: [makePageSearchResult(page)],
          truncated: true,
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();
    expect(textContent(container)).toContain("Release handbook");
    expect(textContent(container)).toContain("More matches exist. Keep typing to narrow them.");
    expect(textContent(container)).not.toContain("Loading more Pages…");
  });

  test("shows indexed Page matches with a quiet partial-coverage notice", async () => {
    const page = makePalettePage({ page: makePage({ id: "indexed", title: "Release handbook" }) });
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={213}
        mode="pages"
        initialQuery="release"
        commands={[]}
        pages={[page]}
        pageSearchBatch={makePageSearchBatch({
          query: "release",
          results: [makePageSearchResult(page)],
          coverage: "indexing",
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();
    expect(textContent(container)).toContain("Release handbook");
    expect(textContent(container)).toContain(
      "Still indexing Pages. Some matches may not appear yet.",
    );
    expect(textContent(container)).not.toContain("Loading more Pages…");
  });

  test("surfaces Core Page-search failures without falling back to local Pages", async () => {
    const pages = [
      makePalettePage({
        page: makePage({
          id: "local-only-page",
          title: "Incomplete local result",
        }),
      }),
    ];
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={211}
        mode="pages"
        initialQuery="authority"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "authority",
          status: "error",
          error: "projection unavailable",
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(textContent(container)).toContain("Full Page search is unavailable");
    expect(textContent(container)).not.toContain("Incomplete local result");
    expect(textContent(container)).not.toContain("No matching pages");
  });

  test("shows the Page empty state only after the current search settles", async () => {
    const pages = [
      makePalettePage({
        page: makePage({
          id: "unrelated-page",
          title: "Release checklist",
          descriptionPreview: "Prepare the packaged build.",
        }),
      }),
    ];
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={22}
        mode="pages"
        initialQuery="vector clocks"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "vector clocks",
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(textContent(container)).toContain("No matching pages");
    expect(textContent(container)).not.toContain("Loading more Pages…");
  });

  test("caps root Page discovery at five results", async () => {
    const pages = Array.from({ length: 10 }, (_, index) =>
      makePalettePage({
        id: `default:page-result-${index}`,
        page: makePage({
          id: `page-result-${index}`,
          title: `Page result ${index}`,
          descriptionPreview: "Root discovery result.",
        }),
      }),
    );
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={23}
        mode="root"
        initialQuery="page"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          results: pages.map((page) => makePageSearchResult(page)),
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    const pageButtons = Array.from(container.querySelectorAll("button[cmdk-item]")).filter(
      (button) => button.textContent?.includes("Page result"),
    );
    expect(pageButtons).toHaveLength(5);
    expect(textContent(container)).toContain("Pages");
  });

  test("surfaces Page body-only matches in root mode", async () => {
    const pages = [
      makePalettePage({
        page: makePage({
          id: "body-only-page",
          title: "Replication design note",
          descriptionPreview: "No local metadata match.",
        }),
      }),
    ];
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={231}
        mode="root"
        initialQuery="vector clocks"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "vector clocks",
          results: [
            {
              projectId: "default",
              pageId: "body-only-page",
              pageKey: null,
              title: "Body-only page",
              status: { optionId: "doing", label: "In Progress" },
              priority: null,
              tags: [],
              assignee: null,
              locationLabel: "Default / In Progress",
              titleParts: [],
              excerpt: "Document vector clocks and replicated queue recovery.",
              excerptParts: [
                { text: "Document ", highlighted: false },
                { text: "vector clocks", highlighted: true },
                { text: " and replicated queue recovery.", highlighted: false },
              ],
              matches: [
                {
                  source: "body",
                  quality: "exact",
                  blockId: "block:vector-clocks",
                  blockType: "paragraph",
                  parts: [
                    { text: "Document ", highlighted: false },
                    { text: "vector clocks", highlighted: true },
                    { text: " and replicated queue recovery.", highlighted: false },
                  ],
                },
              ],
              updatedAt: "2026-08-17T00:00:00.000Z",
            },
          ],
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(textContent(container)).toContain("Body-only page");
    expect(textContent(container)).toContain("vector clocks");
    expect(textContent(container)).toContain("Pages");
  });

  test("keeps five Page results alongside independent command and chat sections", async () => {
    const pages = Array.from({ length: 8 }, (_, index) =>
      makePalettePage({
        id: `default:page-result-${index}`,
        page: makePage({
          id: `page-result-${index}`,
          title: `Page result ${index}`,
        }),
      }),
    );
    mockChatCatalog(
      Array.from({ length: 2 }, (_, index) =>
        chatMatch(makeChat({ sessionId: `page-chat-${index}`, title: `Page chat ${index}` })),
      ),
    );
    const commands = Array.from({ length: 2 }, (_, index) =>
      makePaletteCommand({
        id: `page-command-${index}`,
        title: `Page command ${index}`,
        keywords: ["page"],
      }),
    );
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={24}
        mode="root"
        initialQuery="page"
        commands={commands}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          results: pages.map((page) => makePageSearchResult(page)),
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    const pageButtons = Array.from(container.querySelectorAll("button[cmdk-item]")).filter(
      (button) => button.textContent?.includes("Page result"),
    );
    expect(container.querySelectorAll("button[cmdk-item]")).toHaveLength(10);
    expect(pageButtons).toHaveLength(5);
  });

  test("opens a chat found by a title substring through its Session", async () => {
    const executedItems: CommandPaletteChat[] = [];
    const closeCalls: number[] = [];
    const searched: ChatSearchInput[] = [];
    mockChatQueries({
      search: (input) => {
        searched.push(input);
        return {
          matches: [
            chatMatch(
              makeChat({
                sessionId: "session-server",
                threadId: null,
                projectId: null,
                projectName: null,
                title: "帮我把我的服务器配置一下",
              }),
              { titleRanges: [{ start: 5, end: 8 }] },
            ),
          ],
          complete: true,
        };
      },
    });
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={5}
        mode="chats"
        initialQuery="服务器"
        commands={[]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => {
          closeCalls.push(1);
        }}
        onExecute={(item) => {
          if (item.kind === "chat") executedItems.push(item);
        }}
      />,
    );

    await settleAsyncRender();

    expect(searched.at(-1)).toMatchObject({ query: "服务器", limit: 25 });
    const topResult = container.querySelector('button[cmdk-item][data-selected="true"]');
    expect(textContent(topResult as HTMLElement)).toContain("帮我把我的服务器配置一下");
    await act(async () => {
      fireEvent.click(topResult as HTMLElement);
      await Promise.resolve();
    });

    expect(closeCalls).toHaveLength(1);
    expect(executedItems.map((item) => item.chat.sessionId)).toEqual(["session-server"]);
  });

  test("pages mode does not search or render chats", async () => {
    const pages = [
      makePalettePage({
        page: makePage({
          id: "page-thread-search",
          title: "Thread transcript page",
          descriptionPreview: "Page notes about thread transcript search.",
        }),
      }),
    ];
    const channels: unknown[] = [];
    mockChatQueries({
      search: () => {
        channels.push("chats:search");
        return {
          matches: [chatMatch(makeChat({ title: "Thread transcript session" }))],
          complete: true,
        };
      },
    });
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={6}
        mode="pages"
        initialQuery="thread transcript"
        commands={[]}
        pages={pages}
        pageSearchBatch={makePageSearchBatch({
          query: "thread transcript",
          results: pages.map((page) => makePageSearchResult(page)),
        })}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(container.querySelectorAll("button[cmdk-item]")).toHaveLength(1);
    expect(textContent(container)).not.toContain("Thread transcript session");
    expect(channels).toEqual([]);
  });

  test("lists chats matched only by message history after catalog matches", async () => {
    mockChatQueries({
      search: () => ({
        matches: [chatMatch(makeChat({ sessionId: "title-hit", title: "Snippet notes" }))],
        complete: true,
      }),
      messages: () => ({
        matches: [
          chatMatch(makeChat({ sessionId: "message-hit", title: "Content hit" }), {
            excerpt: {
              text: "the backend snippet arrives here",
              ranges: [{ start: 12, end: 19 }],
              role: "assistant",
            },
          }),
        ],
        truncated: false,
        sources: [{ source: "runtime", state: "complete" }],
      }),
    });

    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={7}
        mode="chats"
        initialQuery="snippet"
        commands={[]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(2));
    const [titleHit, messageHit] = view.getAllByRole("option");
    expect(textContent(titleHit!)).toContain("Snippet notes");
    expect(textContent(messageHit!)).toContain("Content hit");
    expect(textContent(messageHit!)).toContain("Agent: the backend snippet arrives here");
    expect(view.queryByRole("status")).toBeNull();
  });

  test("keeps commands and catalog chats together in root mode", async () => {
    mockChatCatalog([chatMatch(makeChat({ title: "Open historical chat" }))]);
    const { container } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={71}
        mode="root"
        initialQuery="open"
        commands={[makePaletteCommand({ title: "Open settings", keywords: ["open"] })]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await settleAsyncRender();

    expect(textContent(container)).toContain("Open settings");
    expect(textContent(container)).toContain("Open historical chat");
    expect(textContent(container)).toContain("Chats");
  });

  test("keeps five root catalog chats interactive while message history is searched", async () => {
    mockChatQueries({
      search: (input) => ({
        matches: Array.from({ length: 9 }, (_, index) =>
          chatMatch(makeChat({ sessionId: `common-${index}`, title: `Common chat ${index}` })),
        ).slice(0, input.limit),
        complete: true,
      }),
      messages: () => new Promise(() => undefined),
    });
    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={72}
        mode="root"
        initialQuery="common"
        commands={[]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(6));
    expect(view.getAllByRole("option", { name: /Common chat/u })).toHaveLength(5);
    expect(view.getByRole("option", { name: "Show more" })).toBeTruthy();
    expect(view.getByRole("progressbar", { name: "Searching" })).toBeTruthy();
  });

  test("keeps catalog chats when some message history cannot be searched", async () => {
    mockChatQueries({
      search: () => ({
        matches: [chatMatch(makeChat({ title: "Fallback metadata chat" }))],
        complete: true,
      }),
      messages: () => ({
        matches: [],
        truncated: false,
        sources: [{ source: "runtime", state: "partial" }],
      }),
    });
    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={73}
        mode="root"
        initialQuery="fallback"
        commands={[]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );

    await waitFor(() =>
      expect(view.getByRole("status").textContent).toBe("Some chat history couldn’t be searched"),
    );
    expect(view.getByRole("option", { name: /Fallback metadata chat/u })).toBeTruthy();
  });

  test.each([false, true])(
    "keeps history coverage visible whether ranked results were cut (%s)",
    async (truncated) => {
      apiMock.invokeImplementation = async (channel, ...args) => {
        if (channel !== "find:search") return undefined;
        const [, phase] = args as [FindRequest, FindPhase];
        return findFixture(phase, truncated ? [chatFindHit(chatMatch(makeChat()))] : [], {
          truncated,
          coverage: [
            { source: "chat_catalog", state: "complete", truncated },
            { source: "runtime", state: "partial" },
          ],
        });
      };
      const view = render(
        <CommandPaletteSurface
          open
          openTriggerTick={74}
          mode="chats"
          initialQuery="unmatched"
          commands={[]}
          onChangeMode={() => undefined}
          onRequestClose={() => undefined}
          onExecute={() => undefined}
        />,
      );

      await view.findByText("Some chat history couldn’t be searched");
      expect(view.queryAllByRole("option")).toHaveLength(truncated ? 1 : 0);
      expect(Boolean(view.queryByText("More matches exist. Keep typing to narrow them."))).toBe(
        truncated,
      );
    },
  );

  test("skips disabled commands and updates aria-activedescendant during keyboard navigation", async () => {
    const executedItems: CommandPaletteCommand[] = [];
    const { container, getByLabelText } = render(
      <CommandPaletteSurface
        open
        openTriggerTick={4}
        mode="actions"
        initialQuery=""
        commands={[
          makePaletteCommand({
            id: "disabled-command",
            title: "Disabled command",
            subtitle: "Cannot run",
            keywords: ["disabled"],
            disabled: true,
            priority: 300,
          }),
          makePaletteCommand({
            id: "forward-command",
            title: "Forward command",
            subtitle: "Can run",
            keywords: ["forward"],
            priority: 200,
          }),
          makePaletteCommand({
            id: "settings",
            title: "Settings",
            subtitle: "Can run",
            keywords: ["settings"],
            priority: 100,
          }),
        ]}
        pages={[]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={(item) => {
          if (item.kind === "command") executedItems.push(item);
        }}
      />,
    );

    await settleAsyncRender();

    const input = getByLabelText("Command palette search") as HTMLInputElement;
    const firstActiveId = input.getAttribute("aria-activedescendant");
    const firstActive = firstActiveId ? container.querySelector(`[id="${firstActiveId}"]`) : null;

    expect(firstActiveId !== null).toBe(true);
    expect(firstActive?.textContent?.includes("Forward command")).toBe(true);

    await act(async () => {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      await Promise.resolve();
    });
    await settleAsyncRender();

    const nextActiveId = input.getAttribute("aria-activedescendant");
    const nextActive = nextActiveId ? container.querySelector(`[id="${nextActiveId}"]`) : null;

    expect(nextActiveId !== firstActiveId).toBe(true);
    expect(nextActive?.textContent?.includes("Settings")).toBe(true);
    expect(textContent(container).includes("Mock")).toBe(false);
    await act(async () => {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      await Promise.resolve();
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(nextActiveId);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Home" });
      await Promise.resolve();
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(firstActiveId);
    await act(async () => {
      fireEvent.keyDown(input, { key: "ArrowUp" });
      await Promise.resolve();
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(firstActiveId);
    await act(async () => {
      fireEvent.keyDown(input, { key: "End" });
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(executedItems.length).toBe(1);
    expect(executedItems[0]?.id).toBe("settings");
  });

  test("jumps between enabled section entries and list edges with modified arrows", async () => {
    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode="actions"
        commands={[
          makePaletteCommand({ id: "suggested", title: "Suggested action", group: "Suggested" }),
          makePaletteCommand({
            id: "disabled-nav",
            title: "Disabled navigation",
            group: "Navigation",
            disabled: true,
            priority: 200,
          }),
          makePaletteCommand({ id: "back", title: "Navigate back", group: "Navigation" }),
          makePaletteCommand(),
          makePaletteCommand({
            id: "disabled-app",
            title: "Unavailable app action",
            group: "App",
            disabled: true,
          }),
        ]}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />,
    );
    await settleAsyncRender();
    const input = view.getByRole("combobox");
    const press = async (key: string, modifiers: { altKey?: boolean; metaKey?: boolean }) => {
      await act(async () => {
        fireEvent.keyDown(input, { key, ...modifiers });
        await Promise.resolve();
      });
    };
    await press("ArrowDown", { altKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: "Navigate back" }).id,
    );
    await press("ArrowDown", { altKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: "Settings" }).id,
    );
    await press("ArrowUp", { altKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: "Navigate back" }).id,
    );
    await press("ArrowDown", { metaKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: "Settings" }).id,
    );
    await press("ArrowUp", { metaKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      view.getByRole("option", { name: "Suggested action" }).id,
    );
  });

  test("checks the current place and resets it on reopen", async () => {
    const calls: FindRequest[] = [];
    apiMock.invokeImplementation = async (channel, request, phase) => {
      if (channel !== "find:search") return invokeQueryDefault(channel);
      const input = request as FindRequest;
      calls.push(input);
      return findFixture(phase as FindPhase);
    };
    const props = {
      mode: "root" as const,
      commands: [],
      projects: [{ id: "ops", name: "Ops", appearance: DEFAULT_PROJECT_APPEARANCE }] as Project[],
      onChangeMode: () => undefined,
      onRequestClose: () => undefined,
      onExecute: () => undefined,
    };
    const view = render(<CommandPaletteSurface {...props} open openTriggerTick={1} />);
    await openNodexMenu(view.getByRole("button", { name: "Everywhere" }));
    expect(
      view.getByRole("menuitemradio", { name: "Everywhere" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(view.getByRole("menuitemradio", { name: "Ops" }));
    await waitFor(() => expect(calls.at(-1)?.place).toEqual({ kind: "project", projectId: "ops" }));
    view.rerender(<CommandPaletteSurface {...props} open openTriggerTick={2} />);
    await waitFor(() => expect(calls.at(-1)?.place).toEqual({ kind: "everywhere" }));
  });
});

describe("buildCommandPaletteCommands navigation", () => {
  test("builds Codex navigation commands with exact ids, labels, shortcuts, and disabled states", async () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        canGoBack: false,
        canGoForward: true,
        isMac: true,
      }),
    );

    const backCommand = commands.find((command) => command.id === "navigateBack");
    const forwardCommand = commands.find((command) => command.id === "navigateForward");

    expect(backCommand?.id).toBe("navigateBack");
    expect(backCommand?.title).toBe("Back");
    expect(backCommand?.shortcut).toBe("⌘[");
    expect(backCommand?.disabled).toBe(true);
    expect(forwardCommand?.id).toBe("navigateForward");
    expect(forwardCommand?.title).toBe("Forward");
    expect(forwardCommand?.shortcut).toBe("⌘]");
    expect(forwardCommand?.disabled).toBe(false);
  });

  test.each([
    { homeScopeNarrowed: false, canReturnToHomeScope: false, disabled: true },
    { homeScopeNarrowed: true, canReturnToHomeScope: false, disabled: false },
    { homeScopeNarrowed: false, canReturnToHomeScope: true, disabled: false },
  ])("offers a Home scope toggle when the window can switch scopes (%j)", (scenario) => {
    const { disabled, ...context } = scenario;
    const commands = buildCommandPaletteCommands(makeCommandContext(context));

    expect(commands.find((command) => command.id === "toggleHomeScope")?.disabled).toBe(disabled);
  });

  test("builds non-mac navigation shortcut labels", async () => {
    const commands = buildCommandPaletteCommands(
      makeCommandContext({
        canGoBack: true,
        canGoForward: true,
        isMac: false,
      }),
    );

    expect(commands.find((command) => command.id === "navigateBack")?.shortcut).toBe("Ctrl+[");
    expect(commands.find((command) => command.id === "navigateForward")?.shortcut).toBe("Ctrl+]");
  });

  test("builds the Codex renameThread command with shortcut and disabled state", async () => {
    const enabledCommands = buildCommandPaletteCommands(
      makeCommandContext({
        canGoBack: true,
        canGoForward: true,
        isMac: true,
      }),
    );
    const disabledCommands = buildCommandPaletteCommands(
      makeCommandContext({
        canGoBack: true,
        canGoForward: true,
        hasActiveSession: false,
        isMac: false,
      }),
    );
    const enabled = enabledCommands.find((command) => command.id === RENAME_THREAD_COMMAND_ID);
    const disabled = disabledCommands.find((command) => command.id === RENAME_THREAD_COMMAND_ID);

    expect(enabled?.title).toBe("Rename chat");
    expect(enabled?.shortcut).toBe("⌥⌘R");
    expect(enabled?.disabled).toBe(false);
    expect(disabled?.shortcut).toBe("Ctrl+Alt+R");
    expect(disabled?.disabled).toBe(true);
  });
});

test.each(["needle", "/workspace/result.ts"])(
  "Files requires a folder before searching %s",
  async (query) => {
    const previousApi = window.api;
    const previousQuery = apiMock.invokeImplementation;
    const queryOwner = vi.fn(previousQuery);
    apiMock.invokeImplementation = queryOwner;
    const invoke = vi.fn(async () => undefined);
    installWindowApi({ invoke });
    const execute = vi.fn();
    const close = vi.fn();
    const view = render(
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode="files"
        initialQuery={query}
        commands={[]}
        onChangeMode={() => undefined}
        onRequestClose={close}
        onExecute={execute}
      />,
    );
    try {
      expect(await view.findByText("Choose a folder to search files")).toBeTruthy();
      expect(view.queryAllByRole("option")).toHaveLength(0);
      expect(view.queryByRole("progressbar")).toBeNull();
      await act(async () => {
        fireEvent.keyDown(view.getByRole("combobox"), { key: "Enter" });
        await Promise.resolve();
      });
      expect(invoke).not.toHaveBeenCalledWith("file-search:start", expect.anything());
      expect(queryOwner).not.toHaveBeenCalledWith("read-file-metadata", expect.anything());
      expect(execute).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      apiMock.invokeImplementation = previousQuery;
      installWindowApi(previousApi);
    }
  },
);

test("Files keeps empty and pending states out of keyboard selection and opens the full result path", async () => {
  const name = `report-${"🙂".repeat(100)}.ts`;
  const path = `deep/${"nested/".repeat(20)}${name}`;
  const fixture = createFileSearchFixture([{ name, path, type: "file", isSymlink: false }]);
  const updates: unknown[] = [];
  const previousApi = window.api;
  installWindowApi({
    on: fixture.on,
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "file-search:update") {
        updates.push(args[0]);
        return;
      }
      return fixture.invoke(channel, args[0]);
    },
  });
  const execute = vi.fn();
  const close = vi.fn();
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="files"
      commands={[]}
      fileSearchScope={{ hostId: "remote:files-states", roots: ["/files-states"] }}
      onChangeMode={() => undefined}
      onRequestClose={close}
      onExecute={execute}
    />,
  );
  try {
    expect(await view.findByText("Type to search files")).toBeTruthy();
    expect(view.queryAllByRole("option")).toHaveLength(0);
    const input = view.getByRole("combobox");
    await act(async () => {
      fireEvent.change(input, { target: { value: "missing" } });
      await Promise.resolve();
    });
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(view.getByRole("progressbar", { name: "Searching files" })).toBeTruthy();
    expect(view.queryByText("Type to search files")).toBeNull();
    expect(view.queryAllByRole("option")).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      fixture.invoke("file-search:update", updates[0]);
      await Promise.resolve();
    });
    expect(await view.findByText("No matching files")).toBeTruthy();
    expect(view.queryByRole("progressbar")).toBeNull();
    expect(view.queryAllByRole("option")).toHaveLength(0);
    await act(async () => {
      fireEvent.change(input, { target: { value: "report" } });
      await Promise.resolve();
    });
    await waitFor(() => expect(updates).toHaveLength(2));
    await act(async () => {
      fixture.invoke("file-search:update", updates[1]);
      await Promise.resolve();
    });
    expect(await view.findByRole("option")).toBeTruthy();
    expect(view.queryByRole("progressbar")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "file",
        hostId: "remote:files-states",
        file: expect.objectContaining({ fsPath: `/files-states/${path}`, label: name }),
      }),
      expect.any(String),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    installWindowApi(previousApi);
  }
});

test("choosing the current Project folder remains an explicit boundary until context is restored", async () => {
  const previousQuery = apiMock.invokeImplementation;
  const metadata = vi.fn(async () => ({ isFile: true }));
  apiMock.invokeImplementation = async (...args) => {
    if (args[0] === "read-file-metadata") return metadata();
    if (args[0] !== "workspace-directory-entries") return previousQuery(...args);
    const input = args[1] as import("../../../shared/types").WorkspaceDirectoryEntriesInput;
    return {
      workspaceRoot: input.workspaceRoot,
      directoryPath: input.directoryPath ?? "",
      parentPath: null,
      entries: [],
    };
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [selection, setSelection] = useState<CommandPaletteWorkspaceSelection>({
      kind: "context",
    });
    return (
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode="files"
        initialQuery="/outside/file.ts"
        commands={[]}
        fileSearchScope={{ hostId: "local", roots: ["/project"] }}
        workspaceSelection={selection}
        onWorkspaceSelectionChange={setSelection}
        onChangeMode={() => undefined}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />
    );
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Harness />
      <NodexModalHost />
    </QueryClientProvider>,
  );
  try {
    await view.findByRole("option", { name: /file.ts/ });
    expect(metadata).toHaveBeenCalledOnce();
    await openNodexMenu(view.getByRole("button", { name: "Search folder" }));
    const chooseFolder = await view.findByRole("menuitem", { name: "Choose folder" });
    await act(async () => {
      fireEvent.click(chooseFolder);
      await Promise.resolve();
    });
    const current = await view.findByRole("button", { name: "Select current folder" });
    await waitFor(() => expect((current as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(current);
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Choose" }));
      await Promise.resolve();
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await view.findByText("In project");
    await view.findByText("No matching files");
    expect(view.queryAllByRole("option")).toHaveLength(0);
    expect(metadata).toHaveBeenCalledOnce();
    expect(view.getByRole("combobox", { name: "Command palette search" })).toHaveProperty(
      "value",
      "/outside/file.ts",
    );
    await openNodexMenu(view.getByRole("button", { name: "Search folder" }));
    const projectFolder = await view.findByRole("menuitem", { name: "Folder: project" });
    await act(async () => {
      fireEvent.click(projectFolder);
      await Promise.resolve();
    });
    await view.findByRole("option", { name: /file.ts/ });
    expect(metadata).toHaveBeenCalledTimes(2);
    expect(view.getByRole("button", { name: "Search folder" }).textContent).toBe("Folder: project");
  } finally {
    view.unmount();
    apiMock.invokeImplementation = previousQuery;
    queryClient.clear();
  }
});

test("All keeps the corner spinner while Text search is still running beside its results", async () => {
  type Request = import("../../../shared/workspace-text-search").WorkspaceTextSearchRequest;
  type SearchEvent = import("../../../shared/workspace-text-search").WorkspaceTextSearchEvent;
  const requests: Request[] = [];
  const listeners = new Set<(...args: unknown[]) => void>();
  const fixture = createFileSearchFixture([]);
  const previousApi = window.api;
  installWindowApi({
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      if (channel !== "workspace-text-search:event") return fixture.on(channel, listener);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "workspace-text-search:start") requests.push(args[0] as Request);
      else fixture.invoke(channel, args[0]);
    },
  });
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="root"
      initialQuery="needle"
      commands={[]}
      fileSearchScope={{ hostId: "local", roots: ["/pending"] }}
      onChangeMode={() => undefined}
      onRequestClose={() => undefined}
      onExecute={() => undefined}
    />,
  );
  const emit = async (event: SearchEvent) =>
    act(async () => {
      for (const listener of listeners) listener(event);
      await Promise.resolve();
    });
  try {
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(view.queryByText("Searching files…")).toBeNull();
    expect(view.queryAllByRole("option")).toHaveLength(0);
    expect(view.getByRole("progressbar", { name: "Searching" })).toBeTruthy();
    await act(async () => {
      fireEvent.change(view.getByRole("combobox"), { target: { value: "next" } });
      await Promise.resolve();
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    await emit({ requestId: requests[0]!.requestId, type: "done", limited: false });
    expect(view.getByRole("progressbar", { name: "Searching" })).toBeTruthy();
    await emit({
      requestId: requests[1]!.requestId,
      type: "match",
      match: {
        path: "/pending/file.ts",
        root: "/pending",
        relativePath: "file.ts",
        line: 1,
        column: 1,
        preview: "next",
        matchRanges: [{ start: 0, end: 4 }],
      },
    });
    await view.findByRole("option", { name: "/pending/file.ts:1" });
    expect(view.getByRole("progressbar", { name: "Searching" })).toBeTruthy();
  } finally {
    view.unmount();
    installWindowApi(previousApi);
  }
});

test("file search opens directories on the selected host and releases its session", async () => {
  const fixture = createFileSearchFixture([
    { name: "src", path: "src", type: "directory", isSymlink: false },
    { name: "index.ts", path: "src/index.ts", type: "file", isSymlink: false },
  ]);
  const calls: string[] = [];
  const previousApi = window.api;
  installWindowApi({
    on: fixture.on,
    invoke: async (channel: string, ...args: unknown[]) => {
      calls.push(channel);
      return fixture.invoke(channel, args[0]);
    },
  });
  const execute = vi.fn();
  const close = vi.fn();
  const changeMode = vi.fn();
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="files"
      initialQuery="sr"
      commands={[]}
      fileSearchScope={{ hostId: "local", roots: ["/workspace"] }}
      onChangeMode={changeMode}
      onRequestClose={close}
      onExecute={execute}
    />,
  );
  try {
    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(2));
    const input = view.getByRole("combobox");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Tab" });
      await Promise.resolve();
    });
    expect(changeMode).toHaveBeenCalledWith("text");
    expect(input).toHaveProperty("value", "sr");
    expect(execute).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "file",
        file: expect.objectContaining({ fsPath: "/workspace/src", kind: "directory" }),
      }),
      expect.any(String),
    );
    expect(close).toHaveBeenCalledOnce();
    view.unmount();
    await waitFor(() =>
      expect(calls.filter((call) => call === "file-search:stop")).toHaveLength(1),
    );
    expect(calls.filter((call) => call === "file-search:start")).toHaveLength(1);
  } finally {
    view.unmount();
    installWindowApi(previousApi);
  }
});

test("Files keeps matches from a partly searched folder and retries a search that could not run", async () => {
  const fixture = createFileSearchFixture(
    [{ name: "report.ts", path: "src/report.ts", type: "file", isSymlink: false }],
    { incomplete: { reason: "too-large", root: "/big-folder" } },
  );
  let reachable = true;
  const updates: unknown[] = [];
  const previousApi = window.api;
  installWindowApi({
    on: fixture.on,
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "file-search:update") {
        updates.push(args[0]);
        if (!reachable) throw new Error("File search session is not owned by this window");
      }
      return fixture.invoke(channel, args[0]);
    },
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="files"
      initialQuery="report"
      commands={[]}
      fileSearchScope={{ hostId: "local", roots: ["/big-folder"] }}
      onChangeMode={() => undefined}
      onRequestClose={() => undefined}
      onExecute={() => undefined}
    />,
  );
  try {
    expect(await view.findByRole("option", { name: /report\.ts/ })).toBeTruthy();
    expect(view.getByText("“big-folder” is too large to search completely")).toBeTruthy();
    reachable = false;
    await act(async () => {
      fireEvent.change(view.getByRole("combobox"), { target: { value: "repo" } });
      await Promise.resolve();
    });
    const retry = await view.findByRole("option", {
      name: "Couldn’t search files. Select to retry",
    });
    expect(view.queryByText("“big-folder” is too large to search completely")).toBeNull();
    reachable = true;
    const attempts = updates.length;
    await act(async () => {
      fireEvent.click(retry);
      await Promise.resolve();
    });
    expect(await view.findByRole("option", { name: /report\.ts/ })).toBeTruthy();
    expect(updates.length).toBeGreaterThan(attempts);
    expect(
      view.queryByRole("option", { name: "Couldn’t search files. Select to retry" }),
    ).toBeNull();
  } finally {
    view.unmount();
    warn.mockRestore();
    installWindowApi(previousApi);
  }
});

test("Text streams host-scoped matches, filters file types, and fences stale acceptance", async () => {
  const listeners = new Set<(...args: unknown[]) => void>();
  const requests: import("../../../shared/workspace-text-search").WorkspaceTextSearchRequest[] = [];
  const stopped: string[] = [];
  const previousApi = window.api;
  installWindowApi({
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      if (channel !== "workspace-text-search:event") return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "workspace-text-search:start")
        requests.push(args[0] as (typeof requests)[number]);
      if (channel === "workspace-text-search:stop")
        stopped.push((args[0] as { requestId: string }).requestId);
      return undefined;
    },
  });
  const execute = vi.fn();
  const close = vi.fn();
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="text"
      initialQuery="needle"
      commands={[]}
      fileSearchScope={{ hostId: "remote:test", roots: ["/workspace"] }}
      onChangeMode={() => undefined}
      onRequestClose={close}
      onExecute={execute}
    />,
  );
  const emit = async (index: number, line: number) =>
    act(async () => {
      const requestId = requests[index]!.requestId;
      for (const listener of listeners) {
        listener({
          requestId,
          type: "match",
          match: {
            path: "/workspace/file.ts",
            root: "/workspace",
            relativePath: "file.ts",
            line,
            column: 4,
            preview: "a needle",
            matchRanges: [{ start: 2, end: 8 }],
          },
        });
        listener({ requestId, type: "done", limited: false });
      }
      await Promise.resolve();
    });
  try {
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({
      hostId: "remote:test",
      roots: ["/workspace"],
      query: "needle",
    });
    await emit(0, 7);
    const input = view.getByRole("combobox", { name: "Command palette search" });
    await waitFor(() =>
      expect(
        view.getByRole("option", { name: "/workspace/file.ts:7" }).getAttribute("aria-disabled"),
      ).toBeNull(),
    );
    await act(async () => {
      fireEvent.keyDown(input, { key: "F6" });
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(view.getByRole("button", { name: "Search folder" }));
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "F6" });
      fireEvent.change(view.getByRole("textbox", { name: "File types" }), {
        target: { value: "*.ts,!*.test.ts" },
      });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        view.getByRole("option", { name: "/workspace/file.ts:7" }).getAttribute("aria-disabled"),
      ).toBe("true"),
    );
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).not.toHaveBeenCalled();
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.fileMask).toBe("*.ts,!*.test.ts");
    await emit(0, 99);
    expect(view.queryByRole("option", { name: "/workspace/file.ts:99" })).toBeNull();
    await emit(1, 9);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(close).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "text",
        hostId: "remote:test",
        match: expect.objectContaining({ path: "/workspace/file.ts", line: 9, column: 4 }),
      }),
      expect.any(String),
    );
    view.unmount();
    expect(stopped.length).toBeLessThanOrEqual(2);
  } finally {
    view.unmount();
    installWindowApi(previousApi);
  }
});

test("Text keeps Project query and mask history when choosing a different search folder", async () => {
  type Request = import("../../../shared/workspace-text-search").WorkspaceTextSearchRequest;
  const requests: Request[] = [];
  const fileRequests: import("../../../shared/file-search").FileSearchStartInput[] = [];
  const previousApi = window.api;
  const previousQuery = apiMock.invokeImplementation;
  apiMock.invokeImplementation = async (...args) => {
    if (args[0] !== "workspace-directory-entries") return previousQuery(...args);
    const input = args[1] as import("../../../shared/types").WorkspaceDirectoryEntriesInput;
    return {
      workspaceRoot: input.workspaceRoot,
      directoryPath: input.directoryPath ?? "",
      parentPath: null,
      entries: [],
    };
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  installWindowApi({
    on: () => () => undefined,
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "workspace-text-search:start") requests.push(args[0] as Request);
      if (channel === "file-search:start")
        fileRequests.push(args[0] as (typeof fileRequests)[number]);
      return undefined;
    },
  });
  function Harness() {
    const [mode, setMode] = useState<CommandMenuMode>("text");
    const [workspaceSelection, setWorkspaceSelection] = useState<CommandPaletteWorkspaceSelection>({
      kind: "context",
    });
    return (
      <CommandPaletteSurface
        open
        openTriggerTick={1}
        mode={mode}
        initialQuery="needle"
        commands={[]}
        fileSearchScope={{
          hostId: "local",
          roots: ["/history-project/first", "/history-project/second"],
        }}
        workspaceSelection={workspaceSelection}
        onWorkspaceSelectionChange={setWorkspaceSelection}
        onChangeMode={setMode}
        onRequestClose={() => undefined}
        onExecute={() => undefined}
      />
    );
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Harness />
      <NodexModalHost />
    </QueryClientProvider>,
  );
  try {
    const input = view.getByRole("combobox", { name: "Command palette search" });
    await act(async () => {
      fireEvent.change(view.getByRole("textbox", { name: "File types" }), {
        target: { value: "*.ts,!*.test.ts" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Actions" }));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Text" }));
      fireEvent.change(input, { target: { value: "" } });
      await Promise.resolve();
    });
    await view.findByRole("option", { name: "needle" });
    await openNodexMenu(view.getByRole("button", { name: "Search folder" }));
    const folder = await view.findByRole("menuitem", { name: "Choose folder" });
    await act(async () => {
      fireEvent.click(folder);
      await Promise.resolve();
    });
    const folderPath = await view.findByRole("combobox", { name: "Selected folder path" });
    await act(async () => {
      fireEvent.change(folderPath, { target: { value: "/history-project/second" } });
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Choose" }));
      await Promise.resolve();
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect((view.getByRole("textbox", { name: "File types" }) as HTMLInputElement).value).toBe(
        "*.ts,!*.test.ts",
      ),
    );
    const recalledQuery = await view.findByRole("option", { name: "needle" });
    await act(async () => {
      fireEvent.click(recalledQuery);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          hostId: "local",
          roots: ["/history-project/second"],
          query: "needle",
          fileMask: "*.ts,!*.test.ts",
        }),
      ),
    );
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "All" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        hostId: "local",
        roots: ["/history-project/first", "/history-project/second"],
        fileMask: "",
      }),
    );
    await waitFor(() =>
      expect(fileRequests.at(-1)).toMatchObject({
        hostId: "local",
        roots: ["/history-project/first", "/history-project/second"],
      }),
    );
    await act(async () => {
      fireEvent.click(view.getByRole("tab", { name: "Text" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        hostId: "local",
        roots: ["/history-project/second"],
        fileMask: "*.ts,!*.test.ts",
      }),
    );
  } finally {
    view.unmount();
    apiMock.invokeImplementation = previousQuery;
    queryClient.clear();
    installWindowApi(previousApi);
  }
});

test("Text recovers after a terminal error without accepting stale results", async () => {
  type Request = import("../../../shared/workspace-text-search").WorkspaceTextSearchRequest;
  type SearchEvent = import("../../../shared/workspace-text-search").WorkspaceTextSearchEvent;
  const requests: Request[] = [];
  const listeners = new Set<(...args: unknown[]) => void>();
  const previousApi = window.api;
  installWindowApi({
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      if (channel !== "workspace-text-search:event") return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === "workspace-text-search:start") requests.push(args[0] as Request);
      return undefined;
    },
  });
  const execute = vi.fn();
  const close = vi.fn();
  const view = render(
    <CommandPaletteSurface
      open
      openTriggerTick={1}
      mode="text"
      initialQuery="needle"
      commands={[]}
      fileSearchScope={{ hostId: "local", roots: ["/workspace-error"] }}
      onChangeMode={() => undefined}
      onRequestClose={close}
      onExecute={execute}
    />,
  );
  const emit = async (event: SearchEvent) =>
    act(async () => {
      for (const listener of listeners) listener(event);
      await Promise.resolve();
    });
  const match = {
    path: "/workspace-error/result.ts",
    root: "/workspace-error",
    relativePath: "result.ts",
    line: 7,
    column: 1,
    preview: "needle",
    matchRanges: [{ start: 0, end: 6 }],
  };
  try {
    await waitFor(() => expect(requests).toHaveLength(1));
    await emit({ requestId: requests[0]!.requestId, type: "match", match });
    const input = view.getByRole("combobox", { name: "Command palette search" });
    const oldResult = view.getByRole("option", { name: "/workspace-error/result.ts:7" });
    await act(async () => {
      fireEvent.change(input, { target: { value: "broken" } });
      await Promise.resolve();
    });
    expect(oldResult.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).not.toHaveBeenCalled();
    await waitFor(() => expect(requests).toHaveLength(2));
    await emit({
      requestId: requests[1]!.requestId,
      type: "error",
      code: "search-failed",
      message: "Host disconnected",
    });
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toBe("Unable to search files. Try again"),
    );
    expect(view.queryAllByRole("option")).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(close).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.change(input, { target: { value: "recovered" } });
      await Promise.resolve();
    });
    await waitFor(() => expect(requests).toHaveLength(3));
    await emit({ requestId: requests[2]!.requestId, type: "match", match: { ...match, line: 9 } });
    expect(view.queryByRole("alert")).toBeNull();
    await emit({
      requestId: requests[2]!.requestId,
      type: "error",
      code: "search-failed",
      message: "Host disconnected after returning a match",
    });
    expect(view.getByRole("alert").textContent).toBe("Unable to search files. Try again");
    expect(
      view
        .getByRole("alert")
        .compareDocumentPosition(
          view.getByRole("option", { name: "/workspace-error/result.ts:9" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      view
        .getByRole("option", { name: "/workspace-error/result.ts:9" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "text", match: expect.objectContaining({ line: 9 }) }),
      expect.any(String),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    installWindowApi(previousApi);
  }
});
