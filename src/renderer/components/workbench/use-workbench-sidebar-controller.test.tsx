import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { DEFAULT_SNOOZE_OPTIONS } from "@nodex/mobile-protocol/snooze-options";
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { createTestQueryClient, TestQueryProvider } from "@/test/query";
import { useWorkbenchSidebarController } from "./use-workbench-sidebar-controller";

type ControllerInput = Parameters<typeof useWorkbenchSidebarController>[0];

const noop = () => undefined;

function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}

test("releases the catalogs of earlier renders", async () => {
  const fixed = {
    projects: [],
    activeSessionId: null,
    activeSessions: [],
    window: { holdPlace: noop, read: noop, landOnScene: noop, selectProject: noop },
    sidebarState: { ensureProjectExpanded: noop, beginArchive: noop, finishArchive: noop },
    sidebarSync: { refresh: noop, setPinned: noop },
    sidebarCollections: { refresh: noop },
    codexControl: {},
    panelController: {},
    queryClient: {},
    appHandle: {},
    openArchivedChats: noop,
  };
  const input = (catalog: object, knownSessions: object[], threadItemsByKey: Map<string, object>) =>
    ({
      ...fixed,
      catalog,
      knownSessions,
      sidebarThreadModel: { threadItemsByKey },
    }) as unknown as ControllerInput;

  // Settings already read, so nothing but the catalogs below changes between renders.
  const queries = createTestQueryClient();
  queries.setQueryData(["settings", "snoozeOptions"], DEFAULT_SNOOZE_OPTIONS);

  let catalog: object = { active: null };
  let sessions: object[] = [];
  let items = new Map<string, object>();
  const { rerender } = renderHook(
    (props: ControllerInput) => useWorkbenchSidebarController(props),
    {
      initialProps: input(catalog, sessions, items),
      wrapper: ({ children }) => <TestQueryProvider client={queries}>{children}</TestQueryProvider>,
    },
  );
  // As chats work, each of these changes in a render of its own.
  const catalogs: WeakRef<object>[] = [];
  for (let update = 0; update < 20; update += 1) {
    catalog = { active: null };
    catalogs.push(new WeakRef(catalog));
    rerender(input(catalog, sessions, items));
    sessions = [];
    rerender(input(catalog, sessions, items));
    items = new Map();
    rerender(input(catalog, sessions, items));
  }

  await vi.waitFor(() => {
    collectGarbage();
    // React keeps the current render and the one before it.
    const held = catalogs.filter((reference) => reference.deref() !== undefined);
    expect(held.length).toBeLessThanOrEqual(3);
  });
});
