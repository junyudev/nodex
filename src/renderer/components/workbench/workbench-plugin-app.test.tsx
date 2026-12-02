import { activateAppLocale, resetAppLocaleForTests } from "@/lib/i18n";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { WorkbenchAppRail } from "./workbench-app-rail";
import { WorkspaceFilePluginActions } from "@/features/workspace-files/workspace-file-plugin-actions";
import { PluginAppBreadcrumb, PluginAppView } from "@/features/plugins/view/plugin-app-view";
import { createMaitaiStore, MaitaiProvider } from "@/lib/maitai";
import {
  APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR,
  SelectedAppShellHeaderContent,
  WorkbenchSessionScopePath,
} from "@/lib/workbench-ui-scopes";
import { useWorkbenchModRailEntries } from "@/lib/workbench-mod-rail";
import { usePluginAppCatalogChanges } from "@/lib/plugin-app-adapter";
import { renderWithQuery } from "../../test/query";
import { derivePluginAppEntrypoints } from "../../../shared/agent-plugins/app-entrypoints";

const { open, list, subscription } = vi.hoisted(() => ({
  open: vi.fn(),
  list: vi.fn(),
  subscription: vi.fn((_listener: (event: { kind: string }) => void) => () => {}),
}));
vi.mock("@/lib/plugin-app-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plugin-app-adapter")>();
  return {
    ...actual,
    pluginAppAdapter: { ...actual.pluginAppAdapter, open, subscribe: subscription },
  };
});
vi.mock("@/lib/renderer-transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/renderer-transport")>()),
  resolveRendererTransport: () => ({ subscribePluginAppEvents: subscription }),
}));
vi.mock("@/lib/renderer-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/renderer-command")>()),
  invokeRendererQuery: async (_channel: string, projectId: string | null) => ({
    ok: true,
    value: await list(projectId),
  }),
}));

afterEach(() => {
  cleanup();
  resetAppLocaleForTests();
  vi.unstubAllGlobals();
});

const pluginId = "workbench-field-notes@nodex-local";
const catalog = derivePluginAppEntrypoints("notes", [
  {
    name: "open_notes",
    inputSchema: { type: "object" },
    _meta: {
      ui: { resourceUri: "ui://field-notes/view.html" },
      "openai/ui": {
        entrypoints: [{ type: "global" }, { type: "file", extensions: [".fieldnote"] }],
      },
    },
  },
]).map((entry) => ({ pluginId, entryTitle: entry.title, pluginName: "Field Notes", entry }));

test("only the current Project's enabled global app appears in the rail", async () => {
  const translated = catalog.map((entry) => ({
    ...entry,
    localizations: { "zh-CN": { displayName: "笔记" } },
  }));
  list.mockImplementation(async (projectId) => (projectId === "field" ? translated : []));
  const onOpenPluginApp = vi.fn();
  const noop = () => {};
  const Rail = ({ projectId }: { projectId: string }) => {
    usePluginAppCatalogChanges();
    const entries = useWorkbenchModRailEntries(projectId);
    return (
      <WorkbenchAppRail
        modRail={{ entries, open: onOpenPluginApp }}
        destination="home"
        onHome={noop}
        onSpace={noop}
        onAutomations={noop}
        onCustomize={noop}
      />
    );
  };
  vi.stubGlobal("api", { on: () => () => {} });
  const view = renderWithQuery(<Rail projectId="field" />);
  const button = await screen.findByRole("button", { name: "Field Notes" });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(onOpenPluginApp).toHaveBeenCalledWith(
    {
      kind: "global",
      pluginId,
      projectId: "field",
      entryId: '["notes","open_notes","global"]',
      presentation: expect.objectContaining({ pluginName: "Field Notes" }),
    },
    "Field Notes",
  );
  await act(() => activateAppLocale("zh-CN"));
  expect(screen.getByRole("button", { name: "笔记" })).toBe(button);
  await act(() => activateAppLocale("en-US"));
  expect(screen.getByRole("button", { name: "Field Notes" })).toBe(button);
  await act(async () => {
    view.rerender(<Rail projectId="other" />);
  });
  expect(screen.queryByRole("button", { name: "Field Notes" })).toBeNull();
  expect(list).toHaveBeenCalledWith("other");
  await act(async () => {
    view.rerender(<Rail projectId="field" />);
  });
  await screen.findByRole("button", { name: "Field Notes" });
  list.mockResolvedValue([]);
  const invalidate = subscription.mock.lastCall?.[0];
  if (!invalidate) throw new Error("The rail did not subscribe to installation changes");
  await act(async () => {
    invalidate({ kind: "catalog-changed" });
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Field Notes" })).toBeNull());
});

test("the title bar keeps the Mod icon and localizes distinct view titles live", async () => {
  const store = createMaitaiStore();
  const tree = (entryTitle: string) => (
    <MaitaiProvider store={store}>
      <SelectedAppShellHeaderContent />
      <WorkbenchSessionScopePath
        thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
        route={{ routeKey: "/plugin-app", kind: "plugin-app" }}
        selected
      >
        <PluginAppBreadcrumb
          binding={{
            kind: "global",
            pluginId,
            projectId: "field",
            entryId: "notes",
            presentation: {
              pluginName: "Field Notes",
              entryTitle,
              logoUrl: "/notes.svg",
              modViewId: "notes",
              localizations: { "zh-CN": { displayName: "笔记", views: { notes: "审阅" } } },
            },
          }}
        />
      </WorkbenchSessionScopePath>
    </MaitaiProvider>
  );
  const view = renderWithQuery(tree("Field Notes"));
  expect(screen.getByText("Field Notes")).toBeTruthy();
  expect(view.container.querySelector("img")?.getAttribute("src")).toBe("/notes.svg");
  view.rerender(tree("Review"));
  expect(screen.getByText("Field Notes")).toBeTruthy();
  expect(screen.getByText("Review")).toBeTruthy();

  await act(() => activateAppLocale("zh-CN"));
  expect(screen.getByText("笔记")).toBeTruthy();
  expect(screen.getByText("审阅")).toBeTruthy();

  await act(() => activateAppLocale("en-US"));
  expect(screen.getByText("Review")).toBeTruthy();
});

test("the Files action opens the matching viewer with the original host-qualified target", async () => {
  list.mockResolvedValue(catalog);
  const onOpen = vi.fn();
  const actions = (path: string) => (
    <WorkspaceFilePluginActions projectId="field" hostId="host-1" path={path} onOpen={onOpen} />
  );
  const view = renderWithQuery(actions("/workspace/Day.FIELDNOTE"));
  const button = await screen.findByRole("button", { name: "Open with Field Notes" });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(onOpen).toHaveBeenCalledWith(
    {
      kind: "file",
      pluginId,
      projectId: "field",
      entryId: '["notes","open_notes","file"]',
      file: { hostId: "host-1", path: "/workspace/Day.FIELDNOTE" },
      presentation: expect.objectContaining({ pluginName: "Field Notes" }),
    },
    "Day.FIELDNOTE",
  );
  view.rerender(actions("/workspace/Day.txt"));
  expect(screen.queryByRole("button", { name: "Open with Field Notes" })).toBeNull();
});

test.each(["global", "thread", "file"] as const)(
  "a restored %s app keeps its repair actions when the plugin is unavailable",
  async (kind) => {
    open.mockClear();
    open.mockResolvedValue({
      ok: false,
      error: {
        code: "app_unavailable",
        message: "This Mod app is unavailable for this Project.",
      },
    });
    const entry = {
      projectId: "field",
      pluginId,
      entryId: JSON.stringify(["notes", "open_notes", kind]),
    };
    const binding =
      kind === "thread"
        ? ({ ...entry, kind, sessionId: "chat" } as const)
        : kind === "file"
          ? ({ ...entry, kind, file: { hostId: "local", path: "/work/notes.fieldnote" } } as const)
          : ({ ...entry, kind } as const);
    const onOpenPlugins = vi.fn();
    renderWithQuery(
      <PluginAppView
        binding={{
          ...binding,
          presentation: {
            pluginName: "Field Notes",
            entryTitle: "Field Notes",
            target: {
              pluginId,
              pluginName: "workbench-field-notes",
              marketplace: { kind: "local", marketplacePath: "/plugins/marketplace.json" },
            },
          },
        }}
        onOpenPlugins={onOpenPlugins}
      />,
    );
    await screen.findByText("This app is no longer available here.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open in Mods" })));
    expect(onOpenPlugins).toHaveBeenCalledWith(
      expect.stringContaining(encodeURIComponent(pluginId)),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(open).toHaveBeenCalledTimes(2);
  },
);
