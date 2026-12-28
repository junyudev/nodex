import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { act } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NodexHoverCardProvider } from "@/components/ui/hover-card";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { textContent } from "@/test/dom";
// Rows read their chat's unsent draft from the application's Maitai store.
import { renderWithAppMaitai as render, TestMaitaiRoot } from "@/test/app-maitai";
import { render as renderWithoutRoot } from "@testing-library/react";
import { createMaitaiStore, getConcretePersistedAtom } from "@/lib/maitai";
import {
  buildComposerDraftAliases,
  composerDraftsAtom,
  writeComposerDraft,
} from "@/features/local-conversation/view/composer/composer-draft-state";
import { EMPTY_COMPOSER_DRAFT } from "../../../shared/saved-composer-draft";
import type { AgentThreadNow } from "@nodex/agent-runtime/contracts";
import type { CodexSidebarThreadItem } from "@/lib/types";
import { CodexSidebarSection, CodexSidebarThreadRow } from "./codex-sidebar";
import { chooseSession, readChosenSessionId } from "./session-choice";
import type { WorkbenchLocation } from "../../../shared/workbench-layout";
import { createAgentRuntimeActivityStore } from "@/lib/agent-runtime-session-activity";
import { queryKeys } from "@/lib/query-keys";
import { createTestQueryClient, TestQueryProvider } from "@/test/query";
import type { SessionLinkedPage, SessionLinkedPageStore } from "@/lib/session-linked-page";
import type { LinkedPageStatusPort } from "@/lib/linked-page-status-runtime";
import type {
  AgentRuntimeSessionActivity,
  AgentRuntimeSessionActivityChange,
} from "../../../shared/agent-runtime-api";

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1_000;

function makeThreadItem(overrides: Partial<CodexSidebarThreadItem> = {}): CodexSidebarThreadItem {
  return {
    key: "local:test-thread",
    kind: "local",
    backendBinding: { driver: "codex", instanceId: "codex" },
    runLocation: { kind: "local-checkout" },
    hostId: "local",
    threadId: "thread-test",
    parentThreadId: null,
    sessionId: "session-test",
    projectId: "nodex",
    title: "X Plan Codex terminal reverse engineer",
    preview: "",
    cwd: "/Users/asc/repo/nodex",
    updatedAt: Date.now() - TWO_DAYS_MS,
    recencyAt: Date.now() - TWO_DAYS_MS,
    createdAt: Date.now() - TWO_DAYS_MS,
    pinned: false,
    pinnedOrder: null,
    unread: false,
    snooze: null,
    wokeAt: null,
    archived: false,
    statusType: "notLoaded",
    statusActiveFlags: [],
    projectless: false,
    disabled: false,
    ...overrides,
  };
}

function OpenThreadHoverCard({
  item,
  projectLabel,
  branchName,
}: {
  item: CodexSidebarThreadItem;
  projectLabel?: string | null;
  branchName?: string | null;
}) {
  return (
    <TestQueryProvider>
      <NodexHoverCardProvider>
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={item}
            active={false}
            hoverCardOpen
            hoverCardProjectLabel={projectLabel}
            hoverCardBranchName={branchName}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>
      </NodexHoverCardProvider>
    </TestQueryProvider>
  );
}

function renderOpenThreadHoverCard(
  item: CodexSidebarThreadItem,
  props: {
    projectLabel?: string | null;
    branchName?: string | null;
  } = {},
) {
  return render(
    <OpenThreadHoverCard
      item={item}
      projectLabel={props.projectLabel}
      branchName={props.branchName}
    />,
  );
}

describe("codex sidebar thread hover card", () => {
  test("renders title, relative age, project label, and branch metadata", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(makeThreadItem(), {
        projectLabel: "nodex",
        branchName: "feat/thread-tools",
      });
    });

    const hoverCard = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(hoverCard).not.toBeNull();

    const hoverCardText = textContent(hoverCard as HTMLElement);
    expect(hoverCardText.includes("X Plan Codex terminal reverse engineer")).toBe(true);
    expect(hoverCardText.includes("2d")).toBe(true);
    expect(hoverCardText.includes("nodex")).toBe(true);
    expect(hoverCardText.includes("feat/thread-tools")).toBe(true);
  });

  test("rests a quiet chat on its unsent draft, then on its snooze, and lists both", async () => {
    const store = createMaitaiStore();
    const snooze = {
      until: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
      setAt: null,
    };
    const queryClient = createTestQueryClient();
    const renderRow = (item: CodexSidebarThreadItem) => (
      <TestMaitaiRoot store={store}>
        <TestQueryProvider client={queryClient}>
          <NodexHoverCardProvider>
            <NodexTooltipProvider>
              <CodexSidebarThreadRow item={item} active={false} hoverCardOpen onSelect={() => {}} />
            </NodexTooltipProvider>
          </NodexHoverCardProvider>
        </TestQueryProvider>
      </TestMaitaiRoot>
    );
    let view!: ReturnType<typeof renderWithoutRoot>;
    await act(async () => {
      view = renderWithoutRoot(renderRow(makeThreadItem({ snooze })));
    });
    const slotStatus = () =>
      view.container
        .querySelector("[data-app-action-sidebar-thread-status]")
        ?.getAttribute("data-app-action-sidebar-thread-status");
    const hoverCard = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(slotStatus()).toBe("snoozed");
    expect(
      view.getByRole("button", {
        name: "X Plan Codex terminal reverse engineer",
        description: /^Snoozed until /,
      }),
    ).not.toBeNull();
    expect(
      textContent(hoverCard().querySelector("[data-app-action-sidebar-thread-hover-card-snooze]")!),
    ).toMatch(/^Snoozed until (today|tomorrow) at /);

    // The person starts a reply in this chat's Composer and leaves it unsent.
    const writeDraft = (prompt: string) =>
      act(async () => {
        await store.jotaiStore.set(getConcretePersistedAtom(store, composerDraftsAtom), (drafts) =>
          writeComposerDraft(drafts, buildComposerDraftAliases("composer", null, "session-test"), {
            ...EMPTY_COMPOSER_DRAFT,
            prompt,
          }),
        );
      });
    await writeDraft("Half a reply\nmore");
    try {
      expect(slotStatus()).toBe("draft");
      expect(
        textContent(
          hoverCard().querySelector("[data-app-action-sidebar-thread-hover-card-draft]")!,
        ),
      ).toBe("Draft: Half a reply");
      expect(
        view.getByRole("button", {
          name: "X Plan Codex terminal reverse engineer",
          description: /^Unsent draft, Snoozed until /,
        }),
      ).not.toBeNull();

      // News outranks anything the person left behind.
      await act(async () => {
        view.rerender(renderRow(makeThreadItem({ snooze, unread: true })));
      });
      expect(slotStatus()).toBe("unread");
    } finally {
      // Saved drafts outlive the store; leave none behind for other tests.
      await writeDraft("");
    }
  });

  test("snoozes an open chat in one click from its card, and wakes a snoozed one", async () => {
    // On a Wednesday morning every default option is still to come and none repeats another.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 25, 10, 0));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const snoozed: [string, string | null][] = [];
    const woken: string[] = [];
    const openChanges: boolean[] = [];
    const renderRow = (item: CodexSidebarThreadItem) =>
      render(
        <TestQueryProvider>
          <NodexHoverCardProvider>
            <NodexTooltipProvider>
              <CodexSidebarThreadRow
                item={item}
                active={false}
                hoverCardOpen
                onHoverCardOpenChange={(open) => openChanges.push(open)}
                onSelect={() => {}}
                onSnooze={(chat, until) => {
                  snoozed.push([chat.key, until]);
                }}
                onWake={(chat) => {
                  woken.push(chat.key);
                }}
              />
            </NodexTooltipProvider>
          </NodexHoverCardProvider>
        </TestQueryProvider>,
      );
    const footer = () =>
      document.body.querySelector<HTMLElement>(
        '[role="dialog"] [data-app-action-sidebar-thread-hover-card-snooze]',
      );

    let view!: ReturnType<typeof renderRow>;
    await act(async () => {
      view = renderRow(makeThreadItem());
    });
    const monday = footer()!.querySelector<HTMLButtonElement>(
      'button[data-snooze-strip-option="monday 9:00"]',
    )!;
    expect(textContent(monday)).toBe("Mon");
    await act(async () => {
      fireEvent.click(monday);
      await Promise.resolve();
    });
    expect(snoozed).toEqual([["local:test-thread", new Date(2026, 10, 30, 9).toISOString()]]);
    // The chat leaves for its lane, so its card steps aside with it.
    expect(openChanges).toEqual([false]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Until I wake it" }));
      await Promise.resolve();
    });
    expect(snoozed.at(-1)).toEqual(["local:test-thread", null]);

    // Any other time is picked in the line's place, and Escape brings the line back.
    fireEvent.click(screen.getByRole("button", { name: "Snooze until…" }));
    const form = await screen.findByRole("form", { name: "Snooze until" });
    expect(footer()!.contains(form)).toBe(true);
    await act(async () => {
      fireEvent.keyDown(within(form).getByRole("combobox", { name: "Time" }), { key: "Escape" });
      await Promise.resolve();
    });
    expect(screen.queryByRole("form")).toBeNull();
    expect(footer()!.querySelector("[data-snooze-strip-option]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Snooze until…" }));
    const again = await screen.findByRole("form", { name: "Snooze until" });
    fireEvent.click(within(again).getByRole("button", { name: "Snooze" }));
    expect(snoozed.at(-1)).toEqual(["local:test-thread", new Date(2026, 10, 26, 9).toISOString()]);
    view.unmount();

    // A pinned chat stays put, so its card offers no snooze, as its row offers none.
    await act(async () => {
      view = renderRow(makeThreadItem({ pinned: true }));
    });
    expect(footer()).toBeNull();
    view.unmount();

    const snooze = {
      until: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
      setAt: null,
    };
    await act(async () => {
      view = renderRow(makeThreadItem({ snooze }));
    });
    expect(footer()!.querySelector("[data-snooze-strip-option]")).toBeNull();
    expect(textContent(footer()!)).toMatch(/^Snoozed until (today|tomorrow) at .+Wake$/);
    await act(async () => {
      fireEvent.click(footer()!.querySelector<HTMLButtonElement>("[data-snooze-strip-wake]")!);
      await Promise.resolve();
    });
    expect(woken).toEqual(["local:test-thread"]);
    expect(snoozed).toHaveLength(3);
  });

  test("marks an unread chat beside its age", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(makeThreadItem({ unread: true }));
    });

    const hoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const age = hoverCard.querySelector("time")!;
    const dot = hoverCard.querySelector("[data-app-action-sidebar-thread-hover-card-unread]");
    expect(dot).not.toBeNull();
    expect(dot?.parentElement).toBe(age.parentElement);
  });

  test("repeats a waiting chat's status beside its age, since hovering hides the row's own", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(
        makeThreadItem({
          unread: true,
          statusType: "active",
          statusActiveFlags: ["waitingOnUserInput"],
        }),
      );
    });

    const hoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const age = hoverCard.querySelector("time")!;
    const waiting = hoverCard.querySelector("[data-app-action-sidebar-thread-hover-card-waiting]");
    expect(waiting?.parentElement).toBe(age.parentElement);
    // Waiting and unread are separate facts; the card keeps both.
    expect(
      hoverCard.querySelector("[data-app-action-sidebar-thread-hover-card-unread]"),
    ).not.toBeNull();
  });

  test("uses Chat as the projectless fallback label", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(
        makeThreadItem({
          key: "local:projectless",
          threadId: "thread-projectless",
          sessionId: "session-projectless",
          projectId: null,
          cwd: null,
          projectless: true,
          title: "Projectless chat",
        }),
      );
    });

    const hoverCard = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(hoverCard).not.toBeNull();

    const hoverCardText = textContent(hoverCard as HTMLElement);
    expect(hoverCardText.includes("Projectless chat")).toBe(true);
    expect(hoverCardText.includes("Chat")).toBe(true);
  });

  test("does not present Session metadata time as draft conversation age", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(
        makeThreadItem({
          threadId: "session-draft",
          updatedAt: Date.now(),
          recencyAt: null,
          title: "New thread",
        }),
      );
    });

    const hoverCard = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(hoverCard).not.toBeNull();
    expect(hoverCard?.querySelector("time")).toBeNull();
  });

  test("updates an open hover card when a fresh recency snapshot arrives", async () => {
    const staleItem = makeThreadItem({
      recencyAt: Date.now() - 7 * 60 * 60 * 1_000,
    });
    let view!: ReturnType<typeof renderOpenThreadHoverCard>;
    await act(async () => {
      view = renderOpenThreadHoverCard(staleItem);
    });
    expect(textContent(document.body.querySelector('[role="dialog"]') as HTMLElement)).toContain(
      "7h",
    );

    await act(async () => {
      view.rerender(<OpenThreadHoverCard item={{ ...staleItem, recencyAt: Date.now() }} />);
      await Promise.resolve();
    });

    expect(textContent(document.body.querySelector('[role="dialog"]') as HTMLElement)).toContain(
      "now",
    );
  });

  test("renders remote host, branch, and managed worktree as separate metadata", async () => {
    await act(async () => {
      renderOpenThreadHoverCard(
        makeThreadItem({
          kind: "remote",
          hostId: "build-host",
          runLocation: {
            kind: "remote-worktree",
            hostId: "build-host",
            hostDisplayName: "Build workstation",
            path: "/srv/.codex/worktrees/91a6/nodex",
            phase: "ready",
          },
        }),
        {
          projectLabel: "Nodex",
          branchName: "feat/worktree-sidebar",
        },
      );
    });

    const hoverCard = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(hoverCard).not.toBeNull();
    const metadataRows = [
      ...(hoverCard as HTMLElement).querySelectorAll(
        "[data-app-action-sidebar-thread-hover-card-metadata]",
      ),
    ]
      .map((row) => textContent(row).trim())
      .filter(Boolean);
    expect(metadataRows).toEqual(
      expect.arrayContaining(["Nodex", "Build workstation", "feat/worktree-sidebar", "nodex"]),
    );
  });
});

describe("codex sidebar thread row", () => {
  test("shows a Runtime chat's live status and location from its execution owner", async () => {
    const listeners = new Set<(change: AgentRuntimeSessionActivityChange) => void>();
    const store = createAgentRuntimeActivityStore({
      read: async () => ({ sequence: 0, items: [], complete: true }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      // An idle Runtime is never started by a passive row read.
      readConnection: async () => ({ status: "idle" }),
      subscribeConnection: () => () => {},
    });
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.threadExecution.location("root-1"), {
      hostId: "local",
      cwd: "/managed/feature/app",
      managedWorktreePath: "/managed/feature",
    });
    const activity = (
      status: AgentRuntimeSessionActivity["status"],
    ): AgentRuntimeSessionActivity => ({
      sessionId: "session-test",
      threadId: "root-1",
      status,
      activeRunId: status === "running" ? "run-1" : null,
      pendingRequestCount: status === "waiting" ? 1 : 0,
      backgroundTasks: [],
      providerInstanceId: "claude",
      model: "claude-sonnet",
      updatedAt: "2026-10-15T00:00:00.000Z",
    });
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <TestQueryProvider client={client}>
          <NodexTooltipProvider>
            <CodexSidebarThreadRow
              item={makeThreadItem({ statusType: "notLoaded", cwd: null })}
              runtime={{ sessionId: "session-test", rootThreadId: "root-1" }}
              activityStore={store}
              active={false}
              onSelect={() => {}}
            />
          </NodexTooltipProvider>
        </TestQueryProvider>,
      );
    });
    const row = () =>
      view.container.querySelector<HTMLElement>("[data-app-action-sidebar-thread-row]")!;
    expect(
      view.container.querySelector("[data-app-action-sidebar-thread-worktree-icon]"),
    ).not.toBeNull();
    expect(row().dataset.appActionSidebarThreadRunning).toBe("false");

    const push = async (change: AgentRuntimeSessionActivityChange) => {
      await act(async () => {
        for (const listener of listeners) listener(change);
        await Promise.resolve();
      });
    };
    await push({ type: "upsert", sequence: 1, activity: activity("running") });
    await waitFor(() => expect(row().dataset.appActionSidebarThreadRunning).toBe("true"));
    await push({ type: "upsert", sequence: 2, activity: activity("background") });
    await waitFor(() =>
      expect(view.getByRole("img", { name: "Working in background" })).not.toBeNull(),
    );
    expect(row().dataset.appActionSidebarThreadRunning).toBe("false");
    await push({ type: "upsert", sequence: 3, activity: activity("waiting") });
    const describedRow = () =>
      view.queryByRole("button", {
        name: "X Plan Codex terminal reverse engineer",
        description: "Waiting for you",
      });
    await waitFor(() =>
      expect(
        row().querySelector("[data-app-action-sidebar-thread-status='attention']"),
      ).not.toBeNull(),
    );
    expect(describedRow()).not.toBeNull();
    await push({ type: "remove", sequence: 4, sessionId: "session-test" });
    await waitFor(() =>
      expect(row().querySelector("[data-app-action-sidebar-thread-status]")).toBeNull(),
    );
    expect(describedRow()).toBeNull();
  });

  describe("a Runtime chat's hover card", () => {
    const WORKING: AgentRuntimeSessionActivity = {
      sessionId: "session-test",
      threadId: "root-1",
      status: "running",
      activeRunId: "run-1",
      pendingRequestCount: 0,
      backgroundTasks: [],
      readback: {
        runId: "run-1",
        itemId: "item-1",
        text: "I'll **fix the report**, then ship it.",
        startedByPerson: true,
      },
      providerInstanceId: "claude",
      model: "claude-sonnet",
      updatedAt: "2026-11-09T00:00:00.000Z",
    };
    const NOW: AgentThreadNow = {
      said: null,
      doing: null,
      runStatus: "running",
      steps: null,
      failure: null,
    };

    /** Opens the card over a working chat whose thread stands at `now`, and returns its owners. */
    const openCard = async (now: AgentThreadNow) => {
      const listeners = new Set<(change: AgentRuntimeSessionActivityChange) => void>();
      const store = createAgentRuntimeActivityStore({
        read: async () => ({ sequence: 1, items: [WORKING], complete: true }),
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        readConnection: async () => ({ status: "idle" }),
        subscribeConnection: () => () => {},
      });
      const originalApi = window.api;
      onTestFinished(() => {
        window.api = originalApi;
      });
      const thread = { now };
      window.api = {
        invoke: async (channel: string) => {
          if (channel === "agent-runtime:thread:now") return thread.now;
          throw new Error(`Unexpected invoke: ${channel}`);
        },
        on: () => () => {},
      } as unknown as typeof window.api;
      const client = createTestQueryClient();
      const row = (item: CodexSidebarThreadItem) => (
        <TestQueryProvider client={client}>
          <NodexHoverCardProvider>
            <NodexTooltipProvider>
              <CodexSidebarThreadRow
                item={item}
                runtime={{ sessionId: "session-test", rootThreadId: "root-1" }}
                activityStore={store}
                active={false}
                hoverCardOpen
                onSelect={() => {}}
              />
            </NodexTooltipProvider>
          </NodexHoverCardProvider>
        </TestQueryProvider>
      );
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(row(makeThreadItem()));
      });
      return {
        thread,
        card: within(await screen.findByRole("dialog")),
        show: (item: CodexSidebarThreadItem) =>
          act(async () => {
            view.rerender(row(item));
          }),
        push: (change: AgentRuntimeSessionActivityChange) =>
          act(async () => {
            for (const listener of listeners) listener(change);
            await Promise.resolve();
          }),
      };
    };

    test("shows what the agent said it would do while it lists no steps", async () => {
      const { card, push } = await openCard(NOW);
      expect(await card.findByText("fix the report")).not.toBeNull();
      // A readback speaks only for its own Run.
      await push({
        type: "upsert",
        sequence: 2,
        activity: { ...WORKING, activeRunId: "run-2" },
      });
      await waitFor(() => expect(card.queryByText("fix the report")).toBeNull());
    });

    test("shows the steps the work is on instead, and says once what it waits for", async () => {
      const steps = (...statuses: readonly ("completed" | "running" | "pending")[]) =>
        statuses.map((status, index) => ({ text: `Step ${index + 1}`, status }));
      const { card, push, show, thread } = await openCard({
        ...NOW,
        steps: steps("completed", "completed", "running", "pending", "pending"),
      });
      const shown = () => card.queryAllByRole("listitem").map((item) => item.textContent);
      await waitFor(() => expect(shown()).toEqual(["Step 2", "Step 33 / 5", "Step 4"]));
      expect(card.queryByText("fix the report")).toBeNull();

      // The reply ends on a Wait: the step stays, and the wait is said beneath it alone.
      thread.now = {
        ...NOW,
        runStatus: "completed",
        steps: steps("completed", "completed", "completed", "running", "pending"),
      };
      await push({ type: "remove", sequence: 2, sessionId: "session-test" });
      await show(
        makeThreadItem({
          wait: {
            waitId: "wait-1",
            label: "PR #374",
            condition: "checks",
            sinceMs: Date.now(),
            deadlineAtMs: Date.now() + 3_600_000,
            summary: null,
          },
        }),
      );
      await waitFor(() => expect(card.getAllByRole("listitem")[1]?.textContent).toMatch(/^Step 4/));
      expect(card.getAllByText(/^Waiting for CI on PR #374/)).toHaveLength(1);
    });
  });

  test("shows the worktree glyph without changing the row accessible name", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({
              updatedAt: Number.NaN,
              runLocation: {
                kind: "local-worktree",
                path: "/Users/asc/.codex/worktrees/91a6/nodex",
                phase: "ready",
              },
            })}
            active={false}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>,
      );
    });

    expect(
      view.getByRole("button", { name: "X Plan Codex terminal reverse engineer" }),
    ).not.toBeNull();
    const icon = view.container.querySelector("[data-app-action-sidebar-thread-worktree-icon]");
    expect(icon).not.toBeNull();
    expect((icon as HTMLElement).dataset.phase).toBe("ready");

    fireEvent.pointerMove(icon as Element, { pointerType: "mouse" });
    fireEvent.mouseEnter(icon as Element);
    await waitFor(() => {
      expect(view.getByRole("tooltip").textContent).toBe(
        "This conversation is running in a local git worktree.",
      );
    });
  });

  test("marks pending and remote worktree identities without adding row text", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({
              kind: "remote",
              hostId: "build-host",
              updatedAt: Number.NaN,
              runLocation: {
                kind: "remote-worktree",
                hostId: "build-host",
                path: null,
                phase: "pending",
              },
            })}
            active={false}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>,
      );
    });

    const location = view.container.querySelector(
      '[data-app-action-sidebar-thread-run-location="remote-worktree"]',
    );
    expect(location).not.toBeNull();
    expect(location?.querySelectorAll("svg")).toHaveLength(2);
    expect((location?.querySelector("[data-phase]") as HTMLElement | null)?.dataset.phase).toBe(
      "pending",
    );
    expect(
      view.getByRole("button", { name: "X Plan Codex terminal reverse engineer" }),
    ).not.toBeNull();
  });

  test("puts a nested row's unread dot after its title and keeps hover pinning", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({ unread: true })}
            grouped
            active={false}
            onSelect={() => {}}
            onArchive={() => {}}
            onTogglePinned={() => {}}
          />
        </NodexTooltipProvider>,
      );
    });

    const row = view.getByRole("button", {
      name: "X Plan Codex terminal reverse engineer",
      description: "Unread",
    });
    const main = row.querySelector("[data-app-action-sidebar-thread-main]")!;
    const title = main.querySelector("[data-thread-title]")!;
    const status = row.querySelector("[data-app-action-sidebar-thread-status='unread']");
    expect(status).not.toBeNull();
    expect(main.contains(status)).toBe(true);
    expect(title.compareDocumentPosition(status!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(
      row.querySelector(
        "[data-app-action-sidebar-thread-action-rail] [data-app-action-sidebar-thread-pin-session]",
      ),
    ).not.toBeNull();
  });

  test("shows only the spinner while an unread chat is still running", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({ unread: true, statusType: "active" })}
            active={false}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>,
      );
    });

    const row = view.getByRole("button", {
      name: "X Plan Codex terminal reverse engineer",
      description: "Unread",
    });
    const statuses = row.querySelectorAll("[data-app-action-sidebar-thread-status]");
    expect(
      Array.from(statuses, (status) =>
        status.getAttribute("data-app-action-sidebar-thread-status"),
      ),
    ).toEqual(["running"]);
  });

  test("renders the running indicator without row time metadata", async () => {
    let container!: HTMLElement;

    await act(async () => {
      ({ container } = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({ statusType: "active" })}
            active={false}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>,
      ));
    });

    const row = container.querySelector(
      "[data-app-action-sidebar-thread-row]",
    ) as HTMLElement | null;
    expect(row?.dataset.appActionSidebarThreadRunning).toBe("true");
    expect(row?.querySelector("[data-app-action-sidebar-thread-status='running']")).not.toBeNull();
    expect(row?.querySelector("[data-app-action-sidebar-thread-elapsed]")).toBeNull();
  });

  test("keeps relative age out of an idle thread row", async () => {
    let view!: ReturnType<typeof render>;

    await act(async () => {
      view = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({ updatedAt: Date.now() - TWO_DAYS_MS - 60_000 })}
            active={false}
            onSelect={() => {}}
          />
        </NodexTooltipProvider>,
      );
    });

    expect(view.queryByText("2d")).toBeNull();
    expect(
      view.getByRole("button", { name: "X Plan Codex terminal reverse engineer" }),
    ).not.toBeNull();
  });

  test("keeps hover actions out of the main title content flow", async () => {
    let container!: HTMLElement;

    await act(async () => {
      ({ container } = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem()}
            active={false}
            onSelect={() => {}}
            onArchive={() => {}}
            onTogglePinned={() => {}}
          />
        </NodexTooltipProvider>,
      ));
    });

    const row = container.querySelector(
      "[data-app-action-sidebar-thread-row]",
    ) as HTMLElement | null;
    expect(row).not.toBeNull();

    const main = (row as HTMLElement).querySelector(
      "[data-app-action-sidebar-thread-main]",
    ) as HTMLElement | null;
    const actionRail = (row as HTMLElement).querySelector(
      "[data-app-action-sidebar-thread-action-rail]",
    ) as HTMLElement | null;
    expect(main).not.toBeNull();
    expect(actionRail).not.toBeNull();

    expect(
      (main as HTMLElement).querySelector("[data-app-action-sidebar-thread-pin-session]") === null,
    ).toBe(true);
    expect(
      (main as HTMLElement).querySelector("[data-app-action-sidebar-thread-archive]") === null,
    ).toBe(true);
    expect(
      (actionRail as HTMLElement).querySelector("[data-app-action-sidebar-thread-pin-session]") !==
        null,
    ).toBe(true);
    expect(
      (actionRail as HTMLElement).querySelector("[data-app-action-sidebar-thread-archive]") !==
        null,
    ).toBe(true);
  });

  test("keeps the pinned state visible while archive stays in the action rail", async () => {
    let container!: HTMLElement;

    await act(async () => {
      ({ container } = render(
        <NodexTooltipProvider>
          <CodexSidebarThreadRow
            item={makeThreadItem({ pinned: true })}
            active={false}
            onSelect={() => {}}
            onArchive={() => {}}
            onTogglePinned={() => {}}
          />
        </NodexTooltipProvider>,
      ));
    });

    const row = container.querySelector(
      "[data-app-action-sidebar-thread-row]",
    ) as HTMLElement | null;
    expect(row).not.toBeNull();

    const main = (row as HTMLElement).querySelector(
      "[data-app-action-sidebar-thread-main]",
    ) as HTMLElement | null;
    const actionRail = (row as HTMLElement).querySelector(
      "[data-app-action-sidebar-thread-action-rail]",
    ) as HTMLElement | null;
    expect(main).not.toBeNull();
    expect(actionRail).not.toBeNull();

    const restingPin = (main as HTMLElement).querySelector(
      "[data-app-action-sidebar-thread-resting-pin]",
    ) as HTMLButtonElement | null;
    expect(restingPin).not.toBeNull();
    expect(restingPin?.getAttribute("aria-label")).toBe("Unpin chat");
    expect(
      (main as HTMLElement).querySelector("[data-app-action-sidebar-thread-archive]") === null,
    ).toBe(true);
    expect(
      (actionRail as HTMLElement).querySelector("[data-app-action-sidebar-thread-pin-session]") ===
        null,
    ).toBe(true);
    expect(
      (actionRail as HTMLElement).querySelector("[data-app-action-sidebar-thread-archive]") !==
        null,
    ).toBe(true);
  });
});

describe("codex sidebar section", () => {
  test("summarizes chats at the header's end only while collapsed", async () => {
    const section = (collapsed: boolean) => (
      <CodexSidebarSection
        heading="Focus"
        collapsed={collapsed}
        onToggle={() => {}}
        status={<span data-testid="section-status" />}
      >
        <div />
      </CodexSidebarSection>
    );
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(section(false));
    });
    expect(view.queryByTestId("section-status")).toBeNull();

    await act(async () => {
      view.rerender(section(true));
    });
    const toggle = view.getByRole("button", { name: "Focus" });
    const status = view.getByTestId("section-status");
    expect(toggle.contains(status)).toBe(false);
    expect(toggle.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });
});

describe("choosing a chat", () => {
  const sessionLocation = (sessionId: string): WorkbenchLocation => ({
    kind: "session",
    sessionId,
    projectContextId: "nodex",
  });
  const useChoiceClock = () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  };

  test("marks the chat at once, shows it after that frame, and shows only the last of quick choices", () => {
    useChoiceClock();
    let location = sessionLocation("a");
    const shown: string[] = [];
    const choose = (sessionId: string) =>
      chooseSession({
        sessionId,
        location: () => location,
        show: () => {
          shown.push(sessionId);
          location = sessionLocation(sessionId);
        },
      });

    choose("b");
    expect(readChosenSessionId()).toBe("b");
    expect(shown).toEqual([]);
    choose("c");
    expect(readChosenSessionId()).toBe("c");
    vi.advanceTimersToNextFrame();
    expect(shown).toEqual([]);
    vi.runOnlyPendingTimers();
    expect(shown).toEqual(["c"]);
    expect(readChosenSessionId()).toBeNull();
    vi.runAllTimers();
    expect(shown).toEqual(["c"]);
  });

  test("gives way to a navigation that happens before the chat shows", () => {
    useChoiceClock();
    let location = sessionLocation("a");
    const show = vi.fn();
    chooseSession({ sessionId: "b", location: () => location, show });
    location = { kind: "project", projectId: "nodex" };
    vi.runAllTimers();
    expect(show).not.toHaveBeenCalled();
    expect(readChosenSessionId()).toBeNull();
  });

  test("shows the chat at once in a window that is not painting", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    onTestFinished(() => {
      visibility.mockRestore();
    });
    const show = vi.fn();
    chooseSession({ sessionId: "b", location: () => sessionLocation("a"), show });
    expect(show).toHaveBeenCalledOnce();
    expect(readChosenSessionId()).toBeNull();
  });
});

describe("codex sidebar linked Page status", () => {
  const doingPage: SessionLinkedPage = {
    pageId: "page-build",
    pageKey: "LAB-13",
    title: "Tighten sidebar spacing",
    status: { optionId: "doing", label: "Doing" },
  };
  const linkedPageStore = (
    page: SessionLinkedPage | null,
    resolved = true,
  ): SessionLinkedPageStore => ({
    read: (sessionId) => (sessionId === "session-test" ? page : null),
    isResolved: () => resolved,
    subscribeSession: () => () => {},
  });

  async function renderLinkedRow(input: {
    item?: Partial<CodexSidebarThreadItem>;
    active?: boolean;
    page?: SessionLinkedPage | null;
    resolved?: boolean;
    hoverCardOpen?: boolean;
    onHoverCardOpenChange?: (open: boolean) => void;
    onSelect?: () => void;
    onOpenProject?: () => void;
    onOpenLinkedPage?: (page: SessionLinkedPage) => void;
    onCreateLinkedPage?: () => void;
    linkedPageStatus?: LinkedPageStatusPort;
  }) {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <NodexHoverCardProvider>
          <NodexTooltipProvider>
            <CodexSidebarThreadRow
              item={makeThreadItem(input.item)}
              linkedPageStore={linkedPageStore(
                input.page === undefined ? doingPage : input.page,
                input.resolved ?? true,
              )}
              active={input.active ?? false}
              hoverCardOpen={input.hoverCardOpen}
              onHoverCardOpenChange={input.onHoverCardOpenChange}
              onSelect={input.onSelect ?? (() => {})}
              onOpenProject={input.onOpenProject}
              onOpenLinkedPage={input.onOpenLinkedPage}
              onCreateLinkedPage={input.onCreateLinkedPage}
              linkedPageStatus={input.linkedPageStatus}
            />
          </NodexTooltipProvider>
        </NodexHoverCardProvider>,
      );
    });
    return view;
  }

  test("rests a settled chat on its earliest linked Page's Status", async () => {
    const view = await renderLinkedRow({});
    const slot = view.container.querySelector<HTMLElement>(
      "[data-app-action-sidebar-thread-page-status]",
    );
    expect(slot?.dataset.appActionSidebarThreadPageStatus).toBe("doing");
    expect(view.getByRole("img", { name: "Page status: Doing" })).not.toBeNull();
    expect(
      view.getByRole("button", {
        name: "X Plan Codex terminal reverse engineer",
        description: "Page status: Doing",
      }),
    ).not.toBeNull();
  });

  test("gives the slot to unread and live chat states", async () => {
    const unread = await renderLinkedRow({ item: { unread: true } });
    expect(
      unread.container.querySelector("[data-app-action-sidebar-thread-status='unread']"),
    ).not.toBeNull();
    expect(
      unread.container.querySelector("[data-app-action-sidebar-thread-page-status]"),
    ).toBeNull();
    unread.unmount();

    const running = await renderLinkedRow({ item: { statusType: "active" } });
    expect(
      running.container.querySelector("[data-app-action-sidebar-thread-status='running']"),
    ).not.toBeNull();
    expect(
      running.container.querySelector("[data-app-action-sidebar-thread-page-status]"),
    ).toBeNull();
  });

  test("leaves the slot empty without a live linked Page or its Status", async () => {
    const none = await renderLinkedRow({ page: null });
    expect(none.container.querySelector("[data-app-action-sidebar-thread-page-status]")).toBeNull();
    none.unmount();

    const statusless = await renderLinkedRow({ page: { ...doingPage, status: null } });
    expect(
      statusless.container.querySelector("[data-app-action-sidebar-thread-page-status]"),
    ).toBeNull();
  });

  test("opens the linked Page from the hover card without selecting the row", async () => {
    const opened: SessionLinkedPage[] = [];
    let selected = 0;
    await renderLinkedRow({
      hoverCardOpen: true,
      onSelect: () => {
        selected += 1;
      },
      onOpenLinkedPage: (page) => {
        opened.push(page);
      },
    });
    const hoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const linkedPage = hoverCard.querySelector<HTMLButtonElement>(
      `button[data-app-action-sidebar-thread-hover-card-linked-page="${doingPage.pageId}"]`,
    )!;
    expect(textContent(linkedPage)).toContain("LAB-13");
    expect(textContent(linkedPage)).toContain(doingPage.title);
    expect(textContent(linkedPage)).not.toContain("Doing");
    await act(async () => {
      fireEvent.click(linkedPage);
      await Promise.resolve();
    });
    expect(opened).toEqual([doingPage]);
    expect(selected).toBe(0);
  });

  test("offers New page in the Page's place only when resolved with no linked Page, and creates without selecting the row", async () => {
    const unresolved = await renderLinkedRow({
      page: null,
      resolved: false,
      hoverCardOpen: true,
      onCreateLinkedPage: () => {},
    });
    expect(
      document.body.querySelector("[data-app-action-sidebar-thread-hover-card-new-page]"),
    ).toBeNull();
    unresolved.unmount();

    const linked = await renderLinkedRow({
      page: doingPage,
      resolved: true,
      hoverCardOpen: true,
      onCreateLinkedPage: () => {},
    });
    expect(
      document.body.querySelector("[data-app-action-sidebar-thread-hover-card-new-page]"),
    ).toBeNull();
    linked.unmount();

    let created = 0;
    let selected = 0;
    const inactiveOpenChanges: boolean[] = [];
    const inactiveView = await renderLinkedRow({
      active: false,
      page: null,
      resolved: true,
      hoverCardOpen: true,
      onHoverCardOpenChange: (open) => inactiveOpenChanges.push(open),
      onSelect: () => {
        selected += 1;
      },
      onCreateLinkedPage: () => {
        created += 1;
      },
    });
    const inactiveHoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const inactiveButton = inactiveHoverCard.querySelector<HTMLButtonElement>(
      "button[data-app-action-sidebar-thread-hover-card-new-page]",
    )!;
    expect(textContent(inactiveButton).trim()).toBe("New page");

    await act(async () => {
      fireEvent.click(inactiveButton);
      await Promise.resolve();
    });
    expect(created).toBe(1);
    expect(selected).toBe(0);
    expect(inactiveOpenChanges).toEqual([]);
    inactiveView.unmount();

    const activeOpenChanges: boolean[] = [];
    await renderLinkedRow({
      active: true,
      page: null,
      resolved: true,
      hoverCardOpen: true,
      onHoverCardOpenChange: (open) => activeOpenChanges.push(open),
      onCreateLinkedPage: () => {
        created += 1;
      },
    });
    const activeHoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const activeButton = activeHoverCard.querySelector<HTMLButtonElement>(
      "button[data-app-action-sidebar-thread-hover-card-new-page]",
    )!;
    await act(async () => {
      fireEvent.click(activeButton);
      await Promise.resolve();
    });
    expect(created).toBe(2);
    expect(activeOpenChanges).toContain(false);
  });

  test("opens the chat's Project from the hover card without selecting the row", async () => {
    let openedProject = 0;
    let selected = 0;
    const openChanges: boolean[] = [];
    await renderLinkedRow({
      hoverCardOpen: true,
      onHoverCardOpenChange: (open) => openChanges.push(open),
      onSelect: () => {
        selected += 1;
      },
      onOpenProject: () => {
        openedProject += 1;
      },
    });

    const hoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const projectButton = hoverCard.querySelector<HTMLButtonElement>(
      "button[data-app-action-sidebar-thread-hover-card-project]",
    )!;
    expect(projectButton.getAttribute("aria-label")).toBe("Open nodex");
    expect(textContent(projectButton).trim()).toBe("nodex");

    await act(async () => {
      fireEvent.click(projectButton);
      await Promise.resolve();
    });
    expect(openedProject).toBe(1);
    expect(selected).toBe(0);
    expect(openChanges).toContain(false);
  });

  test("changes the linked Page's Status directly from the hover card without selecting the row", async () => {
    let selected = 0;
    let openedPage = 0;
    const loadOptions = vi.fn(async () => [
      { id: "triage", name: "Triage" },
      { id: "doing", name: "Doing" },
      { id: "done", name: "Done" },
    ]);
    const updateStatus = vi.fn(async () => {});

    await renderLinkedRow({
      hoverCardOpen: true,
      onSelect: () => {
        selected += 1;
      },
      onOpenLinkedPage: () => {
        openedPage += 1;
      },
      linkedPageStatus: { loadOptions, updateStatus },
    });

    const hoverCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const statusButton = hoverCard.querySelector<HTMLButtonElement>(
      `button[data-app-action-sidebar-thread-hover-card-linked-page-status="${doingPage.pageId}"]`,
    )!;
    expect(statusButton.getAttribute("aria-label")).toBe(
      `Change status for ${doingPage.title}: Doing`,
    );
    expect(statusButton.getAttribute("data-status-option-id")).toBe("doing");

    await act(async () => {
      fireEvent.click(statusButton);
      await Promise.resolve();
    });
    await waitFor(() => expect(loadOptions).toHaveBeenCalledWith(doingPage.pageId));

    const doneOption = await waitFor(() => {
      const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (candidate) => textContent(candidate).includes("Done"),
      );
      expect(option).toBeDefined();
      return option!;
    });

    await act(async () => {
      fireEvent.click(doneOption);
      await Promise.resolve();
    });

    await waitFor(() => expect(updateStatus).toHaveBeenCalledWith(doingPage.pageId, "done"));
    expect(selected).toBe(0);
    expect(openedPage).toBe(0);
  });

  test("keeps an inactive uncontrolled hover card open after New page, and closes on active New page or Project", async () => {
    vi.useFakeTimers();
    try {
      let created = 0;
      let openedProject = 0;
      const inactiveView = await renderLinkedRow({
        active: false,
        page: null,
        resolved: true,
        onOpenProject: () => {
          openedProject += 1;
        },
        onCreateLinkedPage: () => {
          created += 1;
        },
      });
      const inactiveRow = inactiveView.container.querySelector<HTMLElement>(
        "[data-app-action-sidebar-thread-row]",
      )!;
      fireEvent.mouseEnter(inactiveRow, { clientX: 50, clientY: 15 });
      await act(async () => {
        vi.advanceTimersByTime(700);
        await Promise.resolve();
      });
      const inactiveCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(inactiveCard).not.toBeNull();
      const inactiveNewPageButton = inactiveCard.querySelector<HTMLButtonElement>(
        "button[data-app-action-sidebar-thread-hover-card-new-page]",
      )!;
      await act(async () => {
        fireEvent.click(inactiveNewPageButton);
        await Promise.resolve();
      });
      expect(created).toBe(1);
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

      const projectButton = inactiveCard.querySelector<HTMLButtonElement>(
        "button[data-app-action-sidebar-thread-hover-card-project]",
      )!;
      await act(async () => {
        fireEvent.click(projectButton);
        await Promise.resolve();
      });
      expect(openedProject).toBe(1);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      inactiveView.unmount();

      const activeView = await renderLinkedRow({
        active: true,
        page: null,
        resolved: true,
        onCreateLinkedPage: () => {
          created += 1;
        },
      });
      const activeRow = activeView.container.querySelector<HTMLElement>(
        "[data-app-action-sidebar-thread-row]",
      )!;
      fireEvent.mouseEnter(activeRow, { clientX: 50, clientY: 15 });
      await act(async () => {
        vi.advanceTimersByTime(700);
        await Promise.resolve();
      });
      const activeCard = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(activeCard).not.toBeNull();
      const activeNewPageButton = activeCard.querySelector<HTMLButtonElement>(
        "button[data-app-action-sidebar-thread-hover-card-new-page]",
      )!;
      await act(async () => {
        fireEvent.click(activeNewPageButton);
        await Promise.resolve();
      });
      expect(created).toBe(2);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
