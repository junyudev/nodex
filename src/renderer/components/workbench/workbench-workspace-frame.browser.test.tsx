import { useState, type CSSProperties } from "react";
import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { PanelGroupTree } from "./panel-group-tree";
import type { WorkbenchPanelSplitLeaf } from "../../../shared/workbench-panel-layout";
import "../../globals.css";
import { installRendererThemeFixture } from "@/test/renderer-theme";
import {
  resolveWorkbenchSurfaceStyle,
  resolveWorkbenchWorkspaceInsets,
} from "@/lib/workbench-shell-geometry";
import { getCodexSidebarFloatingOuterClassName } from "@/lib/codex-sidebar-auto-reveal";
import { WorkbenchWorkspaceFrame } from "./workbench-workspace-frame";
import { WorkbenchRouteHost } from "./workbench-route-host";
import { SettingsRouteShell } from "./workbench-settings-route-shell";

installRendererThemeFixture();

// Page loading is independently covered; this suite measures the real route/frame composition.
vi.mock("./workbench-settings-section-pages", () => ({
  SETTINGS_PAGE_COMPONENTS: {
    general: () => <h1>General</h1>,
    "computer-use": () => <h1>Computer use</h1>,
  },
}));

const noop = () => {};
const emptySlot = { content: () => null };

test.each([
  { applicationMenu: true, mod: false },
  { applicationMenu: false, mod: false },
  { applicationMenu: false, mod: true },
])(
  "the surface rises under the titlebar while sidebar and content keep their own top edges ($applicationMenu, Mod: $mod)",
  ({ applicationMenu, mod }) => {
    const insets = resolveWorkbenchWorkspaceInsets(applicationMenu, true);
    const menuHeight = applicationMenu ? 36 : 0;
    const view = render(
      <div
        className="fixed inset-0 flex flex-col"
        style={
          {
            "--app-shell-application-menu-height": `${menuHeight}px`,
            ...resolveWorkbenchSurfaceStyle(insets),
          } as CSSProperties
        }
      >
        <div style={{ height: menuHeight, flexShrink: 0 }} />
        <WorkbenchWorkspaceFrame
          rail={<nav aria-label="App rail" style={{ width: 52, height: "100%" }} />}
        >
          <WorkbenchRouteHost
            location={
              mod
                ? {
                    kind: "plugin_app",
                    binding: {
                      kind: "global",
                      pluginId: "notes@local",
                      entryId: "notes",
                      projectId: null,
                    },
                    title: "Field Notes",
                    returnTo: { kind: "empty" },
                  }
                : { kind: "empty" }
            }
            pluginApp={<article>Mod content</article>}
            sidebar={<aside aria-label="Workspace sidebar" style={{ width: 300 }} />}
            sidebarMounted
            settings={null}
            pendingWorktree={emptySlot}
            settled={emptySlot}
            automations={emptySlot}
            session={{ content: () => <article>Page content</article> }}
          />
        </WorkbenchWorkspaceFrame>
        <aside
          aria-label="Peek sidebar"
          className={getCodexSidebarFloatingOuterClassName(applicationMenu)}
        />
      </div>,
    );
    const sidebar = view
      .getByRole("complementary", { name: "Workspace sidebar" })
      .getBoundingClientRect();
    const surface = view.getByRole("main").getBoundingClientRect();
    const content = view.getByText(mod ? "Mod content" : "Page content").getBoundingClientRect();
    const rail = view.getByRole("navigation").getBoundingClientRect();
    expect(sidebar.top).toBe(applicationMenu ? 36 : 46);
    expect(rail.top).toBe(sidebar.top);
    expect(surface.top).toBe(applicationMenu ? 36 : 0);
    expect(content.top).toBe(applicationMenu ? 82 : 46);
    expect(surface.bottom).toBe(sidebar.bottom);
    expect(surface.left).toBe(sidebar.right);
    if (applicationMenu)
      expect(
        view.getByRole("complementary", { name: "Peek sidebar" }).getBoundingClientRect().top,
      ).toBe(36);
  },
);

test("Windows Computer Use Settings opens at the page gutter", async () => {
  const root = document.documentElement;
  const previousOs = root.dataset.codexOs;
  root.dataset.codexOs = "win32";
  const insets = resolveWorkbenchWorkspaceInsets(true, false);
  try {
    const view = render(
      <div
        className="fixed inset-0 flex flex-col"
        style={resolveWorkbenchSurfaceStyle(insets) as CSSProperties}
      >
        <div style={{ height: 36, flexShrink: 0 }} />
        <WorkbenchWorkspaceFrame
          rail={<nav aria-label="App rail" style={{ width: 52, height: "100%" }} />}
        >
          <SettingsRouteShell
            path="/settings/computer-use"
            onPathChange={noop}
            onBackToApp={noop}
            onAddProject={noop}
            projects={[]}
            activeProjectId={null}
            threadQueueFollowUpsEnabled={false}
            onThreadQueueFollowUpsEnabledChange={noop}
            composerEnterBehavior="enter"
            onComposerEnterBehaviorChange={noop}
            worktreeStartMode="autoBranch"
            onWorktreeStartModeChange={noop}
            worktreeAutoBranchPrefix="codex/"
            onWorktreeAutoBranchPrefixChange={noop}
            taskShorthandPagePromotionEnabled
            onTaskShorthandPagePromotionEnabledChange={noop}
          />
        </WorkbenchWorkspaceFrame>
      </div>,
    );
    await view.findByRole("heading", { name: "Computer use" });
    expect(
      view
        .getByRole("heading", { name: "Computer use" })
        .closest("[data-app-shell-main-surface]")
        ?.getBoundingClientRect().top,
    ).toBe(44);
    expect(view.getByRole("link", { name: "Computer use", hidden: true })).toBeTruthy();
    expect(view.getByRole("link", { name: "Browser", hidden: true })).toBeTruthy();
  } finally {
    if (previousOs === undefined) delete root.dataset.codexOs;
    else root.dataset.codexOs = previousOs;
  }
});

test("splitting a preview beside Home keeps the focused Home control mounted", async () => {
  const leaf = (id: string): WorkbenchPanelSplitLeaf => ({
    type: "leaf",
    id,
    tabIds: [id],
    activeTabId: id,
    mruTabIds: [id],
  });
  const home = leaf("home");
  const preview = leaf("preview");
  function PreviewFixture() {
    const [split, setSplit] = useState(false);
    return (
      <div style={{ width: 800, height: 400 }}>
        <PanelGroupTree
          sessionId="customize"
          panelId="right"
          layout={{
            version: 2,
            activeLeafId: split ? preview.id : home.id,
            mruLeafIds: split ? [preview.id, home.id] : [home.id],
            root: split
              ? {
                  type: "split",
                  id: "preview-split",
                  direction: "horizontal",
                  ratio: 0.5,
                  first: home,
                  second: preview,
                }
              : home,
          }}
          tabItemsByLeafId={{
            home: [
              {
                id: "home",
                title: "Instructions",
                closable: false,
                renderPanel: () => (
                  <input
                    aria-label="Find instructions"
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown") setSplit(true);
                    }}
                  />
                ),
              },
            ],
            preview: [
              {
                id: "preview",
                title: "Preview",
                preview: true,
                renderPanel: () => <p>Instruction preview</p>,
              },
            ],
          }}
          activeTabIdsByLeafId={{ home: "home", preview: "preview" }}
          renderEmptyLeaf={() => null}
          onSelectTab={noop}
          onCloseTab={noop}
          onReorderTab={noop}
          onMoveTab={noop}
          onSplitGroup={noop}
          onActivateGroup={noop}
          onResizeGroup={noop}
        />
      </div>
    );
  }
  const view = render(<PreviewFixture />);
  const input = view.getByRole("textbox", { name: "Find instructions" });
  await act(async () => {
    input.focus();
    await userEvent.keyboard("{ArrowDown}");
  });
  expect(view.getByText("Instruction preview")).toBeVisible();
  expect(document.activeElement).toBe(input);
});
