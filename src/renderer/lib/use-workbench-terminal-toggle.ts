import { useEffect, useState } from "react";
import { makeWorkbenchSceneKey, type WorkbenchSceneOwner } from "../../shared/workbench-scene";
import {
  beginTerminalVisit,
  requestTerminalFocus,
  returnFocusFromPanel,
  returnFocusFromTerminal,
} from "./terminal-focus";
import type { ExecuteWorkbenchUiCommand } from "./use-workbench-scene-commands";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import {
  beginWorkbenchFocus,
  describeWorkbenchTabFocus,
  panelTabFocusTarget,
  readWorkbenchFocusTrail,
} from "./workbench-focus-landing";
import {
  decideTerminalToggle,
  followTerminalVisit,
  type TerminalVisit,
} from "./workbench-terminal-toggle";
import type { WorkbenchWindowOwner } from "./workbench-window-owner";

interface WorkbenchTerminalToggleInput {
  /** The Scene on screen; null where the window shows something else. */
  readonly sceneOwner: WorkbenchSceneOwner | null;
  readonly windowOwner: WorkbenchWindowOwner;
  readonly executeSceneCommand: ExecuteWorkbenchUiCommand;
  /** Opens a Terminal in a group and puts the cursor in it, where the Scene can have one. */
  readonly openTerminal: (
    owner: WorkbenchSceneOwner,
    leafId: string | undefined,
  ) => Promise<unknown>;
  /** Turns a preview into an ordinary tab. */
  readonly keepPreview: (
    owner: WorkbenchSceneOwner,
    preview: { readonly tabId: string; readonly leafId: string },
  ) => Promise<unknown> | void;
}

/** One command that goes to the Terminal and back, in every Scene that can have one. */
export function useWorkbenchTerminalToggle({
  sceneOwner,
  windowOwner,
  executeSceneCommand,
  openTerminal,
  keepPreview,
}: WorkbenchTerminalToggleInput): () => Promise<void> {
  const [visits] = useState(() => new Map<string, TerminalVisit>());
  useEffect(() => {
    if (!sceneOwner) return;
    const ownerKey = makeWorkbenchSceneKey(sceneOwner);
    const read = () => readWorkbenchAgentContext(windowOwner.read(), sceneOwner);
    let before = read();
    return windowOwner.subscribe(() => {
      const after = read();
      const visit = followTerminalVisit(visits.get(ownerKey) ?? null, before, after);
      before = after;
      if (visit) visits.set(ownerKey, visit);
      else visits.delete(ownerKey);
    });
  }, [sceneOwner, visits, windowOwner]);

  return async () => {
    if (!sceneOwner) return;
    const ownerKey = makeWorkbenchSceneKey(sceneOwner);
    const observation = readWorkbenchAgentContext(windowOwner.read(), sceneOwner);
    // A palette or menu only borrows the keyboard, so this is about the surface behind it.
    const origin = readWorkbenchFocusTrail().at(-1) ?? null;
    const terminalFocus = origin?.closest("[data-codex-terminal]")
      ? describeWorkbenchTabFocus(origin)
      : null;
    const step = decideTerminalToggle({
      observation,
      visit: visits.get(ownerKey) ?? null,
      focusedTabId: terminalFocus?.ownerKey === ownerKey ? terminalFocus.tabId : null,
      panelCloses: sceneOwner.kind === "session",
    });
    const landOnComposer = (attempt: ReturnType<typeof beginWorkbenchFocus>) =>
      windowOwner.landOnScene("composer", attempt);

    if (step.kind === "create" || step.kind === "enter") {
      const target =
        step.kind === "enter"
          ? observation?.tabs.find((tab) => tab.tabId === step.tabId)
          : undefined;
      const leafId = target?.groupId ?? observation?.panel.activeGroupId;
      beginTerminalVisit(origin);
      // A group drops its preview once it shows another tab, and this one is about to be returned to.
      const preview = observation?.tabs.find(
        (tab) => tab.groupId === leafId && tab.preview && tab.surface,
      );
      if (preview && leafId) await keepPreview(sceneOwner, { tabId: preview.tabId, leafId });
      if (!target) {
        await openTerminal(sceneOwner, leafId);
        return;
      }
      await executeSceneCommand(sceneOwner, { kind: "activate_tab", tabId: target.tabId });
      requestTerminalFocus(target.surface);
      return;
    }
    if (step.kind === "hide-panel") {
      returnFocusFromPanel(landOnComposer);
      // Full view keeps its width, so closing its content shows the Chat tab again.
      await executeSceneCommand(sceneOwner, { kind: "set_panel_state", collapsed: true });
      return;
    }

    const attempt = beginWorkbenchFocus();
    const returned = returnFocusFromTerminal({ panelHides: false });
    if (step.kind === "uncover") {
      await executeSceneCommand(sceneOwner, { kind: "activate_tab", tabId: step.tabId });
      // A Page puts its own cursor back; the Scene's home is written in through its composer.
      const isHome = observation?.tabs.some((tab) => tab.tabId === step.tabId && tab.protected);
      if (!returned && isHome) landOnComposer(attempt);
      return;
    }
    if (returned) return;
    const beside = observation?.groups.find(
      (group) => group.visible && group.groupId !== terminalFocus?.row && group.selectedTabId,
    );
    if (sceneOwner.kind === "session" && !observation?.panel.size.fullWidth)
      landOnComposer(attempt);
    else if (beside?.selectedTabId)
      windowOwner.focusLanding.request(
        panelTabFocusTarget(ownerKey, beside.groupId, beside.selectedTabId),
        attempt,
      );
  };
}
