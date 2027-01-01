import { getIntl, type IntlShape } from "@/lib/i18n";
import { FileIcon, InstructionsIcon, PluginsIcon } from "@/components/shared/icons";
import { SkillCubeIcon } from "@/components/shared/icons/customize-action-icons";
import { resolveFileResourceIcon } from "@/components/shared/file-resource-icon";
import type { ComponentType } from "react";
import { ImageEditorTabIcon, InboxIcon, ChatIcon } from "@/components/shared/icons";
import {
  isWorkbenchCustomizeItemKind,
  type WorkbenchSurfaceDescriptor,
  type WorkbenchCustomizeItemKind,
} from "../../shared/workbench-scene";
import type { CustomizeHomePage } from "../../shared/customize-routes";
import { customizeHomeTabTitle } from "./workbench-customize-surface";
import {
  getPanelNewTabAction,
  isProjectDefaultView,
  PROJECT_TASKS_ACTION,
} from "./workbench-panel-actions";
import {
  presentWorkbenchPanelTabTitle,
  type WorkbenchPanelTabTitleOptions,
} from "./workbench-panel-tab-title";

export const WORKBENCH_CUSTOMIZE_TAB_ICONS = {
  instruction: InstructionsIcon,
  system_prompt: InstructionsIcon,
  agent_instructions: InstructionsIcon,
  instruction_file: FileIcon,
  plugin: PluginsIcon,
  skill: SkillCubeIcon,
} satisfies Record<WorkbenchCustomizeItemKind, ComponentType<{ className?: string }>>;

/** The Customize Home names and marks the page its sidebar chose. */
const CUSTOMIZE_HOME_ICONS = {
  instructions: InstructionsIcon,
  skills: SkillCubeIcon,
  directory: PluginsIcon,
} satisfies Record<CustomizeHomePage["page"], ComponentType<{ className?: string }>>;

export interface WorkbenchSceneTabPresentation {
  readonly title: string;
  readonly icon?: ComponentType<{ className?: string }>;
}

export function resolveWorkbenchSceneTabPresentation(
  surface: WorkbenchSurfaceDescriptor,
  intl: IntlShape = getIntl(),
  titleOptions: WorkbenchPanelTabTitleOptions = {},
  /** The page a Customize Home shows, which lives in the Customize location. */
  customizeHomePage: CustomizeHomePage["page"] = "instructions",
): WorkbenchSceneTabPresentation {
  if (surface.kind === "customize")
    return {
      title: customizeHomeTabTitle(customizeHomePage, intl),
      icon: CUSTOMIZE_HOME_ICONS[customizeHomePage],
    };
  const title = presentWorkbenchPanelTabTitle(surface, surface.titleSnapshot, intl, titleOptions);
  // A Project's Home is its own Inbox.
  if (surface.kind === "inbox") return { title, icon: InboxIcon };
  if (surface.kind === "conversation") {
    return { title, icon: ChatIcon };
  }
  if (surface.kind === "image_editor") {
    return { title, icon: ImageEditorTabIcon };
  }

  if (
    surface.kind === "db_view" &&
    isProjectDefaultView(surface.config, titleOptions.taskProject)
  ) {
    return { title, icon: PROJECT_TASKS_ACTION.Icon };
  }
  if (surface.kind === "github_thread") return { title };
  if (isWorkbenchCustomizeItemKind(surface.kind))
    return { title, icon: WORKBENCH_CUSTOMIZE_TAB_ICONS[surface.kind] };
  if (surface.kind === "plugin_app") return { title, icon: PluginsIcon };
  if (surface.kind === "page_file")
    return {
      title,
      icon: resolveFileResourceIcon(surface.config.logicalPath ?? surface.config.titleSnapshot),
    };
  return { title, icon: getPanelNewTabAction(surface.kind).Icon };
}
