import { useMemo, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ModUiSurface } from "../../../../shared/mods/ui/protocol";
import type { ModUiNode, ModUiTree } from "../../../../shared/mods/ui/tree";
import {
  ModUiActions,
  ModUiActionsContext,
  ModUiChildren,
  modUiLead,
  ModUiLeadContext,
  ModUiComponentsContext,
  type ModUiComponents,
} from "./mod-ui-children";
import * as content from "./mod-ui-content";
import { ModUiHostContext } from "./mod-ui-context";
import * as controls from "./mod-ui-controls";
import * as list from "./mod-ui-list";
import type { ModUiStore } from "./mod-ui-store";

const COMPONENTS: ModUiComponents = {
  ...content,
  ...controls,
  ...list,
  // Drawn by the view itself, in the place its surface has for them.
  Actions: () => null,
};

const actionsIn = (tree: ModUiTree): readonly (ModUiNode | string)[] =>
  tree.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.type === "Actions" ? node.children : actionsIn(node.children);
  });

/** Draws what a Mod's native view asks for, with Nodex's own components. */
export function ModUiView({
  store,
  surface,
  openLink,
  actionsContainer,
}: {
  readonly store: ModUiStore;
  readonly surface: ModUiSurface;
  readonly openLink: (href: string) => void;
  /** Where the surface shows the view's actions, such as a section's heading. */
  readonly actionsContainer?: HTMLElement | null;
}) {
  const tree = useSyncExternalStore(store.subscribe, store.getTree);
  const host = useMemo(() => ({ store, surface, openLink }), [store, surface, openLink]);
  const actions = actionsIn(tree);
  const inSidebar = surface === "sidebar";
  const lead = inSidebar || actions.length === 0 ? null : modUiLead(tree);
  return (
    <ModUiComponentsContext value={COMPONENTS}>
      <ModUiHostContext value={host}>
        <ModUiActionsContext value={actions}>
          {inSidebar ? (
            <div className="flex max-h-[min(60vh,480px)] min-w-0 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 pb-1 text-base">
              <ModUiChildren nodes={tree} />
            </div>
          ) : (
            <div className="h-full min-h-0 overflow-x-hidden overflow-y-auto">
              <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-2 px-5 py-4 text-base">
                {actions.length > 0 && lead === null ? (
                  <div className="flex items-center justify-end gap-1">
                    <ModUiActions />
                  </div>
                ) : null}
                <ModUiLeadContext value={lead}>
                  <ModUiChildren nodes={tree} />
                </ModUiLeadContext>
              </div>
            </div>
          )}
          {inSidebar && actionsContainer && actions.length > 0
            ? createPortal(<ModUiActions />, actionsContainer)
            : null}
        </ModUiActionsContext>
      </ModUiHostContext>
    </ModUiComponentsContext>
  );
}
