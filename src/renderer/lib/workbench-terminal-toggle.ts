import type { WorkbenchRendererObservation } from "../../shared/nodex-app-tools/workbench";

/** The Terminal someone was last shown in a Scene, and what it took the place of. */
export interface TerminalVisit {
  readonly tabId: string;
  readonly groupId: string;
  /** The tab the Terminal covered in its group, when it covered one. */
  readonly coveredTabId: string | null;
  /** The content panel was closed until it opened onto this Terminal. */
  readonly openedPanel: boolean;
}

type PanelObservation = Pick<WorkbenchRendererObservation, "groups" | "panel" | "tabs">;
type PanelGroup = PanelObservation["groups"][number];

const isTerminalTab = (observation: PanelObservation, tabId: string | null): boolean =>
  observation.tabs.some((tab) => tab.tabId === tabId && tab.surface?.kind === "terminal");

/** The selected Terminals a panel shows, or would show once open, its active group's first. */
function selectedTerminals(observation: PanelObservation) {
  const { activeGroupId, maximizedGroupId } = observation.panel;
  return observation.groups
    .filter(
      (group) =>
        (maximizedGroupId === null || group.groupId === maximizedGroupId) &&
        isTerminalTab(observation, group.selectedTabId),
    )
    .sort(
      (left, right) =>
        Number(right.groupId === activeGroupId) - Number(left.groupId === activeGroupId),
    )
    .map((group) => ({ groupId: group.groupId, tabId: group.selectedTabId! }));
}

/**
 * Follows a Scene from one presentation to the next, whoever changed it, so that a Terminal
 * reached by its tab, a menu or an Agent can be put away like one opened with the shortcut.
 */
export function followTerminalVisit(
  visit: TerminalVisit | null,
  before: PanelObservation | null,
  after: PanelObservation | null,
): TerminalVisit | null {
  if (!after) return null;
  const opened = !after.panel.collapsed && (before?.panel.collapsed ?? true);
  const selectedBefore = (groupId: string) =>
    before?.groups.find((group) => group.groupId === groupId)?.selectedTabId ?? null;
  const entered = selectedTerminals(after).find(
    ({ groupId, tabId }) =>
      selectedBefore(groupId) !== tabId ||
      (opened && (groupId === after.panel.activeGroupId || groupId === visit?.groupId)),
  );
  if (entered) {
    const { groupId, tabId } = entered;
    const replaced = selectedBefore(groupId);
    // Going from one Terminal to another is still the same visit.
    const current = visit?.groupId === groupId && visit.tabId === replaced ? visit : null;
    const covered = replaced !== null && !(before && isTerminalTab(before, replaced));
    return {
      tabId,
      groupId,
      coveredTabId: current ? current.coveredTabId : covered ? replaced : null,
      openedPanel: opened || (current?.openedPanel === true && !after.panel.collapsed),
    };
  }
  if (!visit) return null;
  const group = after.groups.find((candidate) => candidate.tabIds.includes(visit.tabId));
  if (!group) return null;
  const stays =
    !after.panel.collapsed &&
    group.groupId === visit.groupId &&
    group.selectedTabId === visit.tabId;
  return stays || !visit.openedPanel ? visit : { ...visit, openedPanel: false };
}

export type TerminalToggleStep =
  /** Opens a Terminal in the active group. */
  | { readonly kind: "create" }
  /** Shows a Terminal that is already open and puts the cursor in it. */
  | { readonly kind: "enter"; readonly tabId: string }
  /** Shows what the Terminal covered. */
  | { readonly kind: "uncover"; readonly tabId: string }
  | { readonly kind: "hide-panel" }
  /** Leaves a Terminal in its own split where it is and only takes the cursor out of it. */
  | { readonly kind: "leave" };

/**
 * What the Terminal shortcut does next: into a Terminal from anywhere else, and from a Terminal
 * back to what was there before it.
 */
export function decideTerminalToggle(input: {
  readonly observation: PanelObservation | null;
  readonly visit: TerminalVisit | null;
  /** The Terminal tab the cursor is in. */
  readonly focusedTabId: string | null;
  /** A chat can close its content panel. A Project's panel always shows. */
  readonly panelCloses: boolean;
}): TerminalToggleStep {
  const { observation, visit, focusedTabId, panelCloses } = input;
  if (!observation) return { kind: "create" };
  const group = observation.groups.find(
    (candidate) => focusedTabId !== null && candidate.tabIds.includes(focusedTabId),
  );
  if (!group || !isTerminalTab(observation, focusedTabId)) {
    const target = nextTerminal(observation, visit);
    return target ? { kind: "enter", tabId: target } : { kind: "create" };
  }
  const current = visit?.tabId === focusedTabId ? visit : null;
  if (panelCloses && current?.openedPanel) return { kind: "hide-panel" };
  const uncovered = tabBehindTerminal(observation, group, focusedTabId, current);
  if (uncovered) return { kind: "uncover", tabId: uncovered };
  return panelCloses && observation.groups.length === 1
    ? { kind: "hide-panel" }
    : { kind: "leave" };
}

function nextTerminal(observation: PanelObservation, visit: TerminalVisit | null): string | null {
  const shown = selectedTerminals(observation).map(({ tabId }) => tabId);
  const open = observation.groups
    .flatMap((group) =>
      group.tabIds.map((tabId) => ({
        tabId,
        active: group.groupId === observation.panel.activeGroupId,
      })),
    )
    .filter(({ tabId }) => isTerminalTab(observation, tabId));
  const last = open.find(({ tabId }) => tabId === visit?.tabId)?.tabId;
  if (last && shown.includes(last)) return last;
  return shown[0] ?? last ?? (open.find(({ active }) => active) ?? open[0])?.tabId ?? null;
}

/** What the Terminal covered, or its nearest neighbor when that is gone or unknown. */
function tabBehindTerminal(
  observation: PanelObservation,
  group: PanelGroup,
  terminalTabId: string | null,
  visit: TerminalVisit | null,
): string | null {
  if (visit?.coveredTabId && group.tabIds.includes(visit.coveredTabId)) return visit.coveredTabId;
  const index = group.tabIds.findIndex((tabId) => tabId === terminalTabId);
  const isOther = (tabId: string) => !isTerminalTab(observation, tabId);
  return group.tabIds.slice(0, index).findLast(isOther) ?? group.tabIds.find(isOther) ?? null;
}
