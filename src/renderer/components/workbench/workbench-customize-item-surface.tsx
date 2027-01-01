import { lazy } from "react";
import { ApplicationSurface } from "@/bootstrap/application-surface";
import type { CustomizeNavigation } from "@/features/plugins/customize-navigation";
import { workbenchFileSurfaceKey } from "@/features/skills/skill-file-lifecycle";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import {
  customizeItemFromSurface,
  customizeSurfaceRequest,
  updateCustomizeSurface,
  type WorkbenchCustomizeSurface,
} from "@/lib/workbench-customize-surface";
import type { WorkbenchSceneOwner } from "../../../shared/workbench-scene";

const loadCustomize = () => import("@/features/plugins/view/plugins-route");

export const CustomizeHome = lazy(async () => ({ default: (await loadCustomize()).CustomizeHome }));

const CustomizeItemSurface = lazy(async () => ({
  default: (await loadCustomize()).CustomizeItemSurface,
}));

/** Loads Customize and what it paints first while the pointer is on its way to the rail entry. */
export function prefetchCustomize(
  ...input: Parameters<Awaited<ReturnType<typeof loadCustomize>>["prefetchCustomizeHome"]>
): void {
  void loadCustomize().then((customize) => customize.prefetchCustomizeHome(...input));
}

export function WorkbenchCustomizeItemSurface({
  surface,
  sceneOwner,
  navigation,
  hostId,
  onClose,
}: {
  readonly surface: WorkbenchCustomizeSurface;
  readonly sceneOwner: WorkbenchSceneOwner;
  readonly navigation: CustomizeNavigation;
  readonly hostId: string;
  readonly onClose: () => void;
}) {
  const windowOwner = useWorkbenchWindowOwner();
  const context =
    surface.kind === "instruction" || surface.kind === "system_prompt"
      ? { hostId, projectId: navigation.projectId }
      : { hostId: surface.config.hostId, projectId: surface.config.projectId };
  // An item opened from this one reads from where this one does, whatever the Home shows now.
  const itemNavigation: CustomizeNavigation = {
    ...navigation,
    openItem: (item, options) => navigation.openItem(item, { context, ...options }),
  };
  return (
    <ApplicationSurface resetKey={surface.stateKey}>
      <CustomizeItemSurface
        key={surface.stateKey}
        item={customizeItemFromSurface(surface)}
        context={context}
        host={{
          navigation: itemNavigation,
          onClose,
          onRetarget: (item, options) => {
            const request = customizeSurfaceRequest(item, context, options?.title);
            if (
              updateCustomizeSurface(windowOwner, sceneOwner, surface, request) !==
              "shown-elsewhere"
            )
              return;
            // One tab per item: show the tab that has it, and let this one go.
            itemNavigation.openItem(item, { mode: "durable", title: options?.title });
            onClose();
          },
          onTitleChange: (titleSnapshot) => {
            updateCustomizeSurface(windowOwner, sceneOwner, surface, { titleSnapshot });
          },
          surfaceKey: workbenchFileSurfaceKey(sceneOwner, surface.id),
        }}
      />
    </ApplicationSurface>
  );
}
