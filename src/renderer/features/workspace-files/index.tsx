import { lazy, type ComponentProps } from "react";
import { ApplicationSurface } from "@/bootstrap/application-surface";

const WorkspaceFilesPanelView = lazy(async () => ({
  default: (await import("./workspace-files-panel")).WorkspaceFilesPanel,
}));

export function WorkspaceFilesPanel(props: ComponentProps<typeof WorkspaceFilesPanelView>) {
  return (
    <ApplicationSurface resetKey={props.tab.id}>
      <WorkspaceFilesPanelView {...props} />
    </ApplicationSurface>
  );
}

export { decideWorkspaceFileTabOpen, type WorkspaceFileOpenMode } from "./workspace-file-tab-model";
export {
  getWorkspaceFileDomTabId,
  getWorkspaceFileName,
  isWorkspacePathInsideRoot,
  resolveWorkspaceFilePreviewKind,
  resolveWorkspaceSourceLanguage,
  WORKSPACE_TEXT_EDITABLE_MAX_BYTES,
  WORKSPACE_TEXT_LOAD_MAX_BYTES,
} from "./workspace-file-model";
export type {
  WorkspaceFilesDraftState,
  WorkspaceFilesTab,
  WorkspaceFilesTabState,
} from "./workspace-file-types";
export type { WorkspaceFilesReview } from "./workspace-files-panel";
