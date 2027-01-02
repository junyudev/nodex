import { describe, expect, test } from "vite-plus/test";
import type { WorkbenchRendererObservation } from "../../shared/nodex-app-tools/workbench";
import {
  decideTerminalToggle,
  followTerminalVisit,
  type TerminalVisit,
} from "./workbench-terminal-toggle";

type Observation = Pick<WorkbenchRendererObservation, "groups" | "panel" | "tabs">;
interface Group {
  readonly tabs: readonly string[];
  readonly selected: string | null;
}
interface PanelView {
  readonly groups: Readonly<Record<string, Group>>;
  readonly active: string;
  readonly collapsed: boolean;
  readonly maximized?: string;
}

/** Tabs named `terminal…` are Terminals; every other tab is a Page. */
function observe(view: PanelView): Observation {
  return {
    panel: {
      collapsed: view.collapsed,
      activeGroupId: view.active,
      maximizedGroupId: view.maximized ?? null,
      size: {},
    },
    groups: Object.entries(view.groups).map(([groupId, group]) => ({
      groupId,
      tabIds: [...group.tabs],
      selectedTabId: group.selected,
      visible: !view.collapsed,
      focused: false,
    })),
    tabs: Object.values(view.groups).flatMap((group) =>
      group.tabs.map((tabId) => ({
        tabId,
        surface: { kind: tabId.startsWith("terminal") ? "terminal" : "page_stage" },
      })),
    ),
  } as unknown as Observation;
}

/** A Scene whose panel answers the Terminal shortcut; `cursor` is null while it is in the chat. */
function openScene(initial: PanelView, panelCloses = true) {
  let view = initial;
  let cursor: string | null = null;
  let visit: TerminalVisit | null = null;
  const change = (next: PanelView) => {
    const before = observe(view);
    view = next;
    visit = followTerminalVisit(visit, before, observe(view));
  };
  const select = (tabId: string, collapsed = false) => {
    const [groupId, group] = Object.entries(view.groups).find(([, { tabs }]) =>
      tabs.includes(tabId),
    )!;
    change({
      ...view,
      active: groupId,
      collapsed,
      groups: { ...view.groups, [groupId]: { ...group, selected: tabId } },
    });
  };
  return {
    get shown() {
      return view.collapsed ? null : view.groups[view.active]!.selected;
    },
    get cursor() {
      return cursor;
    },
    get groups() {
      return view.groups;
    },
    change,
    select(tabId: string) {
      select(tabId);
      cursor = tabId;
    },
    focus(tabId: string | null) {
      cursor = tabId;
    },
    close() {
      change({ ...view, collapsed: true });
      cursor = null;
    },
    press() {
      const step = decideTerminalToggle({
        observation: observe(view),
        visit,
        focusedTabId: cursor,
        panelCloses,
      });
      if (step.kind === "create") {
        const group = view.groups[view.active]!;
        change({
          ...view,
          collapsed: false,
          groups: {
            ...view.groups,
            [view.active]: { tabs: [...group.tabs, "terminal"], selected: "terminal" },
          },
        });
        cursor = "terminal";
      } else if (step.kind === "enter") {
        select(step.tabId);
        cursor = step.tabId;
      } else if (step.kind === "uncover") {
        select(step.tabId);
        cursor = null;
      } else {
        if (step.kind === "hide-panel") change({ ...view, collapsed: true });
        cursor = null;
      }
      return step.kind;
    },
  };
}

const panel = (tabs: readonly string[], selected: string | null, collapsed = false): PanelView => ({
  groups: { main: { tabs, selected } },
  active: "main",
  collapsed,
});

describe("Terminal shortcut", () => {
  test("opens a closed panel onto a new Terminal, then closes it again", () => {
    const scene = openScene(panel(["page"], "page", true));
    expect(scene.press()).toBe("create");
    expect(scene).toMatchObject({ shown: "terminal", cursor: "terminal" });
    expect(scene.press()).toBe("hide-panel");
    expect(scene.press()).toBe("enter");
    expect(scene).toMatchObject({ shown: "terminal", cursor: "terminal" });
    expect(scene.press()).toBe("hide-panel");
  });

  test("covers the tab someone is reading and brings it back", () => {
    const scene = openScene(panel(["terminal", "one", "two", "three"], "two"));
    expect(scene.press()).toBe("enter");
    expect(scene.shown).toBe("terminal");
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("two");
  });

  test("moves the cursor into a Terminal that is already showing before putting it away", () => {
    const scene = openScene(panel(["page"], "page"));
    scene.press();
    scene.focus(null);
    expect(scene.press()).toBe("enter");
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("page");
  });

  test("puts away a Terminal reached by its tab like one reached with the shortcut", () => {
    const scene = openScene(panel(["one", "two", "terminal"], "one"));
    scene.select("terminal");
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("one");
  });

  test("treats going from one Terminal to another as one visit", () => {
    const scene = openScene(panel(["page", "other", "terminal-1", "terminal-2"], "page"));
    scene.select("terminal-1");
    scene.select("terminal-2");
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("page");
    expect(scene.press()).toBe("enter");
    expect(scene.shown).toBe("terminal-2");
  });

  test("falls back to the nearest tab when the covered one is gone", () => {
    const scene = openScene(panel(["one", "two", "terminal"], "one"));
    scene.press();
    scene.change(panel(["two", "terminal"], "terminal"));
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("two");
  });

  test("closes the panel over the last Terminal, except in a Project, whose panel always shows", () => {
    expect(openTerminalOnly(true)).toBe("hide-panel");
    expect(openTerminalOnly(false)).toBe("leave");
    function openTerminalOnly(panelCloses: boolean) {
      const scene = openScene(panel(["terminal"], "terminal"), panelCloses);
      expect(scene.press()).toBe("enter");
      return scene.press();
    }
  });

  test("keeps a panel open once someone has used it for something else", () => {
    const scene = openScene(panel(["page"], "page", true));
    scene.press();
    scene.select("page");
    expect(scene.press()).toBe("enter");
    expect(scene.press()).toBe("uncover");
    expect(scene.shown).toBe("page");
  });

  test("leaves a Terminal in its own split where it is and only moves the cursor", () => {
    const scene = openScene({
      groups: {
        main: { tabs: ["page"], selected: "page" },
        below: { tabs: ["terminal"], selected: "terminal" },
      },
      active: "main",
      collapsed: false,
    });
    expect(scene.press()).toBe("enter");
    expect(scene.cursor).toBe("terminal");
    expect(scene.press()).toBe("leave");
    expect(scene.cursor).toBeNull();
    expect(scene.groups.below!.selected).toBe("terminal");
  });

  test("returns to the Terminal hidden behind a maximized group", () => {
    const scene = openScene({
      groups: {
        main: { tabs: ["page"], selected: "page" },
        below: { tabs: ["terminal"], selected: "terminal" },
      },
      active: "main",
      collapsed: false,
      maximized: "main",
    });
    expect(scene.press()).toBe("enter");
    expect(scene.cursor).toBe("terminal");
  });
});
