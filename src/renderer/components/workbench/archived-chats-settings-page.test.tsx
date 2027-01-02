import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AgentRuntimeDeletionImpact } from "../../../shared/agent-runtime-api";
import type { CodexSidebarSnapshot, CodexSidebarThreadItem, Project } from "../../../shared/types";
import { agentRuntimeRuntime } from "../../lib/agent-runtime-runtime";
import { renderWithAppMaitai } from "../../test/app-maitai";
import { TestQueryProvider } from "../../test/query";
import { ArchivedChatsSettingsPage } from "./archived-chats-settings-page";

const invoke = vi.fn();
const subscribeCodexEvents = vi.fn((_callback: unknown) => () => undefined);
const subscribeProjectSessionChanges = vi.fn((_callback: unknown) => () => undefined);
const workspaceSessionCommand = vi.fn();
const successToast = vi.fn();
const infoToast = vi.fn();
const dangerToast = vi.fn();

vi.mock("@/components/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => successToast(...args),
    info: (...args: unknown[]) => infoToast(...args),
    danger: (...args: unknown[]) => dangerToast(...args),
  },
}));

vi.mock("@/lib/api", () => ({
  subscribeCodexEvents: (callback: unknown) => subscribeCodexEvents(callback),
  subscribeProjectSessionChanges: (callback: unknown) => subscribeProjectSessionChanges(callback),
}));

vi.mock("@/lib/workspace-catalog-commands", () => ({
  workspaceSessionCommands: {
    delete: (sessionId: string, input: { readonly keepFiles: boolean }) =>
      workspaceSessionCommand("delete", sessionId, input),
    unarchive: (sessionId: string) => workspaceSessionCommand("unarchive", sessionId),
  },
}));

vi.mock("@/lib/workbench-settings-runtime", () => ({
  readArchivedChats: (refresh: boolean) =>
    invoke("codex:sidebar:snapshot", { includeArchived: true, refresh }),
  unarchiveChat: (threadId: string) => invoke("codex:thread:unarchive", threadId),
  deleteArchivedChat: (threadId: string) => invoke("codex:thread:delete-archived", threadId),
}));

function chat(
  threadId: string,
  overrides: Partial<CodexSidebarThreadItem> = {},
): CodexSidebarThreadItem {
  return {
    key: threadId,
    kind: "local",
    backendBinding: { driver: "codex", instanceId: "codex" },
    runLocation: { kind: "local-checkout" },
    hostId: "local",
    threadId,
    parentThreadId: null,
    sessionId: null,
    projectId: "project-a",
    title: `Chat ${threadId}`,
    preview: `Preview ${threadId}`,
    cwd: "/repo/nodex",
    updatedAt: 200,
    createdAt: 100,
    pinned: false,
    pinnedOrder: null,
    unread: false,
    snooze: null,
    wokeAt: null,
    archived: true,
    statusType: "idle",
    statusActiveFlags: [],
    projectless: false,
    disabled: false,
    ...overrides,
  };
}

function snapshot(items: CodexSidebarThreadItem[]): CodexSidebarSnapshot {
  return {
    items,
    pinnedThreadIds: [],
    projectAssignments: {},
    projectlessThreadIds: [],
    generatedAt: 300,
  };
}

const projects = [{ id: "project-a", name: "Nodex" }] as Project[];

const onOpenThread = vi.fn();
/** What deleting each Session takes along, where a test says so. */
const impacts = new Map<string, Partial<AgentRuntimeDeletionImpact>>();

/** Opens a confirmation and waits until it knows what the deletion takes along. */
async function confirmDeletion(view: ReturnType<typeof renderPage>, trigger: string, name: string) {
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: trigger }));
  });
  await waitFor(() =>
    expect(view.getByRole("button", { name }).hasAttribute("disabled")).toBe(false),
  );
}

function renderPage() {
  return renderWithAppMaitai(
    <ArchivedChatsSettingsPage
      onOpenThread={onOpenThread}
      activeProjectId={null}
      browserAnchor={null}
      browserDetail={null}
      composerEnterBehavior="enter"
      isMacPlatform
      onComposerEnterBehaviorChange={() => undefined}
      onOpenBrowserDetail={() => undefined}
      onPathChange={() => undefined}
      onAddProject={() => undefined}
      onTaskShorthandPagePromotionEnabledChange={() => undefined}
      onThreadQueueFollowUpsEnabledChange={() => undefined}
      onWorktreeAutoBranchPrefixChange={() => undefined}
      onWorktreeStartModeChange={() => undefined}
      open
      path="/settings/data-controls"
      projects={projects}
      taskShorthandPagePromotionEnabled={false}
      threadQueueFollowUpsEnabled={false}
      worktreeAutoBranchPrefix="codex/"
      worktreeStartMode="autoBranch"
    />,
    { wrapper: TestQueryProvider },
  );
}

describe("Archived chats settings", () => {
  beforeEach(() => {
    invoke.mockReset();
    subscribeCodexEvents.mockClear();
    subscribeProjectSessionChanges.mockClear();
    workspaceSessionCommand.mockReset();
    successToast.mockReset();
    infoToast.mockReset();
    dangerToast.mockReset();
    onOpenThread.mockReset();
    impacts.clear();
    vi.spyOn(agentRuntimeRuntime, "deletionImpact").mockImplementation(async ({ sessionIds }) =>
      sessionIds.map((sessionId) => ({
        sessionId,
        forks: [],
        files: [],
        historyKeptBy: [],
        ...impacts.get(sessionId),
      })),
    );
  });

  test("groups and sorts archived chats with the Settings pickers", async () => {
    invoke.mockResolvedValue(
      snapshot([
        chat("alpha", { title: "Alpha task", updatedAt: 250, createdAt: 100 }),
        chat("beta", { title: "Beta task", updatedAt: 200, createdAt: 150 }),
      ]),
    );
    const view = renderPage();
    const alpha = await view.findByText("Alpha task");
    const beta = view.getByText("Beta task");
    expect(alpha.compareDocumentPosition(beta)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(view.getByRole("button", { name: "Delete archived chats in Nodex" })).toBeTruthy();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Group archived chats" }));
    });
    const noGrouping = await view.findByRole("menuitem", { name: "None" });
    await act(async () => {
      fireEvent.click(noGrouping);
    });
    expect(view.queryByRole("button", { name: "Delete archived chats in Nodex" })).toBeNull();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Sort archived chats" }));
    });
    const byCreated = await view.findByRole("menuitem", { name: "Created" });
    await act(async () => {
      fireEvent.click(byCreated);
    });
    expect(view.getByText("Beta task").compareDocumentPosition(view.getByText("Alpha task"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  test("restores and deletes a Runtime-bound chat through its Session", async () => {
    const runtime = chat("runtime-thread", {
      title: "Runtime task",
      sessionId: "session-runtime",
      runtimeBound: true,
    });
    invoke.mockImplementation(async (channel: string) => {
      if (channel === "codex:sidebar:snapshot") return snapshot([runtime]);
      throw new Error(`Unexpected ${channel}`);
    });
    workspaceSessionCommand.mockResolvedValue({ id: "session-runtime" });

    const view = renderPage();
    expect(await view.findByText("Runtime task")).toBeTruthy();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Unarchive" }));
    });
    await waitFor(() =>
      expect(workspaceSessionCommand).toHaveBeenCalledWith("unarchive", "session-runtime"),
    );
    expect(invoke).not.toHaveBeenCalledWith("codex:thread:unarchive", "runtime-thread");
  });

  test("loads, unarchives, and permanently deletes only after confirmation", async () => {
    const alpha = chat("alpha", { title: "Alpha task" });
    const beta = chat("beta", { title: "Beta task", updatedAt: 150 });
    invoke.mockImplementation(async (channel: string, threadId?: string) => {
      if (channel === "codex:sidebar:snapshot") return snapshot([alpha, beta]);
      if (channel === "codex:thread:unarchive" && threadId === "alpha") return { id: "alpha" };
      if (channel === "codex:thread:delete-archived" && threadId === "beta") return true;
      throw new Error(`Unexpected ${channel}`);
    });
    const view = renderPage();

    expect(await view.findByText("Alpha task")).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getAllByRole("button", { name: "Unarchive" })[0]!);
    });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("codex:thread:unarchive", "alpha"));
    expect(view.queryByText("Alpha task")).toBeNull();
    await waitFor(() =>
      expect(infoToast).toHaveBeenCalledWith("Unarchived chat", expect.anything()),
    );

    await confirmDeletion(view, "Delete archived chat Beta task", "Delete");
    expect(view.getByRole("dialog", { name: "Delete “Beta task”?" })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("codex:thread:delete-archived", "beta");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("codex:thread:delete-archived", "beta"),
    );
    expect(view.queryByText("Beta task")).toBeNull();
  });

  test("routes ACP archive lifecycle through the durable Session authority", async () => {
    const acp = chat("acp-thread", {
      backendBinding: { driver: "acpRegistry", instanceId: "claude-agent-acp" },
      sessionId: "session-acp",
      title: "ACP task",
    });
    invoke.mockImplementation(async (channel: string) => {
      if (channel === "codex:sidebar:snapshot") return snapshot([acp]);
      throw new Error(`Unexpected ${channel}`);
    });
    workspaceSessionCommand.mockResolvedValue({ id: "session-acp" });

    const view = renderPage();
    expect(await view.findByText("ACP task")).toBeTruthy();
    expect(subscribeProjectSessionChanges).toHaveBeenCalledOnce();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Unarchive" }));
    });
    await waitFor(() =>
      expect(workspaceSessionCommand).toHaveBeenCalledWith("unarchive", "session-acp"),
    );
    expect(invoke).not.toHaveBeenCalledWith("codex:thread:unarchive", "acp-thread");

    invoke.mockImplementation(async (channel: string) => {
      if (channel === "codex:sidebar:snapshot") return snapshot([acp]);
      throw new Error(`Unexpected ${channel}`);
    });
    const deleteView = renderPage();
    expect(await deleteView.findByText("ACP task")).toBeTruthy();
    await confirmDeletion(deleteView, "Delete archived chat ACP task", "Delete");
    await act(async () => {
      fireEvent.click(deleteView.getByRole("button", { name: "Delete" }));
    });
    await waitFor(() =>
      expect(workspaceSessionCommand).toHaveBeenCalledWith("delete", "session-acp", {
        keepFiles: false,
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith("codex:thread:delete-archived", "acp-thread");
  });

  test("deletes the selected archived chats sequentially in order", async () => {
    const chats = ["alpha", "beta", "gamma"].map((id) => chat(id));
    const releases = new Map<string, () => void>();
    const deleted: string[] = [];
    invoke.mockImplementation(async (channel: string, threadId?: string) => {
      if (channel === "codex:sidebar:snapshot") return snapshot(chats);
      if (channel !== "codex:thread:delete-archived" || !threadId)
        throw new Error(`Unexpected ${channel}`);
      deleted.push(threadId);
      await new Promise<void>((resolve) => releases.set(threadId, resolve));
      return true;
    });
    const view = renderPage();
    expect(await view.findByText("Chat alpha")).toBeTruthy();
    await confirmDeletion(view, "Delete all", "Delete");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    for (const [index, id] of ["alpha", "beta", "gamma"].entries()) {
      await waitFor(() => expect(releases.has(id)).toBe(true));
      expect(deleted).toEqual(["alpha", "beta", "gamma"].slice(0, index + 1));
      await act(async () => {
        releases.get(id)!();
        await Promise.resolve();
      });
    }
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(deleted).toEqual(["alpha", "beta", "gamma"]);
    expect(successToast).toHaveBeenCalledWith("Deleted 3 chats", undefined);
    expect(dangerToast).not.toHaveBeenCalled();
  });

  test("stops bulk deletion at the first error and refreshes the remaining targets", async () => {
    const chats = ["alpha", "beta", "gamma"].map((id) => chat(id));
    let releaseFirst: (() => void) | undefined;
    let snapshotReads = 0;
    const deleted: string[] = [];
    invoke.mockImplementation(async (channel: string, threadId?: string) => {
      if (channel === "codex:sidebar:snapshot") {
        snapshotReads++;
        return snapshot(snapshotReads === 1 ? chats : chats.slice(1));
      }
      if (channel !== "codex:thread:delete-archived" || !threadId)
        throw new Error(`Unexpected ${channel}`);
      deleted.push(threadId);
      if (threadId === "beta") throw new Error("beta is still in use");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      return true;
    });
    const view = renderPage();
    expect(await view.findByText("Chat alpha")).toBeTruthy();
    await confirmDeletion(view, "Delete all", "Delete");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    await waitFor(() => expect(releaseFirst).toBeDefined());
    expect(deleted).toEqual(["alpha"]);
    expect(snapshotReads).toBe(1);
    await act(async () => {
      releaseFirst!();
      await Promise.resolve();
    });
    await waitFor(() => expect(snapshotReads).toBe(2));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(deleted).toEqual(["alpha", "beta"]);
    expect(view.queryByText("Chat alpha")).toBeNull();
    expect(view.getByText("Chat beta")).toBeTruthy();
    expect(view.getByText("Chat gamma")).toBeTruthy();
    expect(dangerToast).toHaveBeenCalledWith("Couldn’t delete all of the chats", {
      description: "beta is still in use",
    });
    expect(successToast).not.toHaveBeenCalled();
  });

  const runtimeChat = (id: string) =>
    chat(`thread-${id}`, { title: `Chat ${id}`, sessionId: id, runtimeBound: true });
  const fork = (id: string) => ({ sessionId: id, threadId: `thread-${id}`, title: `Chat ${id}` });
  const sent = (...names: string[]) => names.map((name) => ({ name, sizeBytes: 10 }));
  const deletions = () =>
    workspaceSessionCommand.mock.calls.filter(([command]) => command === "delete");

  test("shows the forks that use a chat and deletes them before it, keeping files if asked", async () => {
    invoke.mockResolvedValue(snapshot([runtimeChat("source")]));
    impacts.set("source", { forks: [fork("fork"), fork("fork-of-fork")], files: sent("a.txt") });
    impacts.set("fork", { forks: [fork("fork-of-fork")], files: sent("b.pdf", "c.json") });
    impacts.set("fork-of-fork", { historyKeptBy: ["Cursor"] });
    const view = renderPage();
    await view.findByText("Chat source");

    await confirmDeletion(view, "Delete archived chat Chat source", "Delete all 3 chats");
    expect(view.getByText(/history Cursor may keep/u)).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Open Chat fork" }));
    });
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("thread-fork");
    expect(view.queryByRole("dialog")).toBeNull();
    expect(deletions()).toEqual([]);

    await confirmDeletion(view, "Delete archived chat Chat source", "Delete all 3 chats");
    const files = view.getByRole("checkbox", { name: /^Also delete the 3 files/u });
    expect(files.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      fireEvent.click(files);
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete all 3 chats" }));
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(deletions()).toEqual(
      ["fork-of-fork", "fork", "source"].map((id) => ["delete", id, { keepFiles: true }]),
    );
    expect(successToast).toHaveBeenCalledWith("Deleted 3 chats", {
      description: "3 files are now in the Library",
      action: expect.objectContaining({ label: "View" }),
    });

    // The next deletion starts from the last choice.
    await act(async () => view.unmount());
    const reopened = renderPage();
    await reopened.findByText("Chat source");
    await confirmDeletion(reopened, "Delete archived chat Chat source", "Delete all 3 chats");
    expect(reopened.getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
  });

  test("deletes what it can of a group and names the chats a fork outside it holds", async () => {
    invoke.mockResolvedValue(snapshot(["source", "fork", "held"].map((id) => runtimeChat(id))));
    impacts.set("source", { forks: [fork("fork")] });
    impacts.set("held", { forks: [fork("outside")], files: sent("kept.txt") });
    const view = renderPage();
    await view.findByText("Chat source");

    await confirmDeletion(view, "Delete all", "Delete");
    expect(view.getByText("Used by “Chat outside”")).toBeTruthy();
    expect(view.queryByRole("checkbox")).toBeNull();
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(deletions().map(([, id]) => id)).toEqual(["fork", "source"]);
    expect(view.getByText("Chat held")).toBeTruthy();
  });
});
