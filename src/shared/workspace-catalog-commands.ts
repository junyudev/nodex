import type {
  ProjectCreateInput,
  ProjectLifecycleInput,
  ProjectLifecycleMutationResult,
  ProjectOrderInput,
  ProjectPinnedInput,
  ProjectPinnedOrderInput,
  ProjectSessionCreateInput,
  ProjectSessionPlacement,
  ProjectSessionPinnedInput,
  ProjectSessionRenameInput,
  ProjectSessionUnreadInput,
  ProjectSessionSettledInput,
  ProjectSessionSnoozeInput,
  ProjectSessionUpdateInput,
} from "./types";
import type {
  BuiltinSidebarLane,
  SidebarSectionArchiveInput,
  SidebarSectionCreateInput,
  SidebarSectionMoveItemInput,
  SidebarSectionRenameInput,
  SidebarSectionRevisionInput,
  SidebarSectionSessionCreateInput,
} from "./sidebar-sections";

export interface OperationIdentifiedCommand<Payload> {
  readonly operationId: string;
  readonly payload: Payload;
}

export interface ProjectCreateCommandPayload {
  readonly projectId: string;
  readonly input: ProjectCreateInput;
}

export interface ProjectPinnedCommandPayload extends ProjectPinnedInput {
  readonly projectId: string;
}

export interface ProjectLifecycleCommandPayload extends ProjectLifecycleInput {
  readonly projectId: string;
}

export type ProjectCreateCommandInput = OperationIdentifiedCommand<ProjectCreateCommandPayload>;
export type ProjectReorderCommandInput = OperationIdentifiedCommand<ProjectOrderInput>;
export type ProjectPinnedCommandInput = OperationIdentifiedCommand<ProjectPinnedCommandPayload>;
export type ProjectPinnedOrderCommandInput = OperationIdentifiedCommand<ProjectPinnedOrderInput>;
export type ProjectLifecycleCommandInput =
  OperationIdentifiedCommand<ProjectLifecycleCommandPayload>;
export type ProjectLifecycleCommittedValue = Extract<
  ProjectLifecycleMutationResult,
  { readonly kind: "updated" }
>;
export interface ProjectLifecycleCommandRejected {
  readonly ok: false;
  readonly outcome: Exclude<ProjectLifecycleMutationResult, { readonly kind: "updated" }>;
}

export interface ProjectSessionIdentityPayload {
  readonly sessionId: string;
}

export interface ProjectSessionCreateCommandPayload {
  readonly sessionId: string;
  readonly input: ProjectSessionCreateInput;
}

export interface ProjectSessionEnsureDefaultDraftCommandPayload {
  readonly candidateSessionId: string;
  readonly projectId: string | null;
}

export interface ProjectSessionUpdateCommandPayload extends ProjectSessionIdentityPayload {
  readonly input: ProjectSessionUpdateInput;
}

export interface ProjectSessionRenameCommandPayload extends ProjectSessionIdentityPayload {
  readonly input: ProjectSessionRenameInput;
}

export interface ProjectSessionPinnedCommandPayload
  extends ProjectSessionIdentityPayload, ProjectSessionPinnedInput {}

export type ProjectSessionSnoozeCommandInput = OperationIdentifiedCommand<
  ProjectSessionIdentityPayload & ProjectSessionSnoozeInput
>;

export interface ProjectSessionUnreadCommandPayload
  extends ProjectSessionIdentityPayload, ProjectSessionUnreadInput {}

export interface ProjectSessionPlaceCommandPayload {
  readonly sessionId: string;
  readonly placement: ProjectSessionPlacement;
}

export type ProjectSessionCreateCommandInput =
  OperationIdentifiedCommand<ProjectSessionCreateCommandPayload>;
export type ProjectSessionEnsureDefaultDraftCommandInput =
  OperationIdentifiedCommand<ProjectSessionEnsureDefaultDraftCommandPayload>;
export type ProjectSessionClaimDraftCommandInput = OperationIdentifiedCommand<
  ProjectSessionIdentityPayload & {
    /** The words that name the chat. They come whole, since a Mod could miss a secret cut in two. */
    readonly words: string;
    /** Mods the person left out of the message. */
    readonly withoutMods?: readonly string[];
  }
>;
export type ProjectSessionUpdateCommandInput =
  OperationIdentifiedCommand<ProjectSessionUpdateCommandPayload>;
export type ProjectSessionRenameCommandInput =
  OperationIdentifiedCommand<ProjectSessionRenameCommandPayload>;
export type ProjectSessionDeleteCommandInput =
  OperationIdentifiedCommand<ProjectSessionIdentityPayload>;
export type ProjectSessionPlaceCommandInput =
  OperationIdentifiedCommand<ProjectSessionPlaceCommandPayload>;
export type ProjectSessionPinnedCommandInput =
  OperationIdentifiedCommand<ProjectSessionPinnedCommandPayload>;
export type ProjectSessionArchiveCommandInput =
  OperationIdentifiedCommand<ProjectSessionIdentityPayload>;
export type ProjectSessionOpenedCommandInput =
  OperationIdentifiedCommand<ProjectSessionIdentityPayload>;
export type ProjectSessionUnreadCommandInput =
  OperationIdentifiedCommand<ProjectSessionUnreadCommandPayload>;
export type ProjectSessionSettledCommandInput =
  OperationIdentifiedCommand<ProjectSessionSettledInput>;
/** Settles every chat that asked nothing of the requesting Member since `idleBefore` (Unix ms). */
export type ProjectSessionsSettleIdleCommandInput = OperationIdentifiedCommand<{
  readonly idleBefore: number;
}>;
/**
 * A person resolves one of a chat's Waits: `stop` ends it without waking the chat, or dismisses a
 * wake that could not reach it; `wake_again` sends that wake once more. Core requires that the
 * person may manage the chat.
 */
export type ProjectSessionWaitResolveCommandInput = OperationIdentifiedCommand<{
  readonly waitId: string;
  readonly action: "stop" | "wake_again";
}>;

export interface SidebarSectionIdentityPayload {
  readonly sectionId: string;
}

export interface SidebarSectionCreateCommandPayload {
  readonly sectionId: string;
  readonly input: SidebarSectionCreateInput;
}

export interface SidebarSectionRenameCommandPayload extends SidebarSectionIdentityPayload {
  readonly input: SidebarSectionRenameInput;
}

export interface SidebarSectionRevisionCommandPayload
  extends SidebarSectionIdentityPayload, SidebarSectionRevisionInput {}

export interface SidebarSectionSessionsReorderCommandPayload extends SidebarSectionIdentityPayload {
  readonly orderedSessionIds: readonly string[];
}

export interface SidebarSectionSessionsArchiveCommandPayload extends SidebarSectionIdentityPayload {
  readonly input?: SidebarSectionArchiveInput;
  readonly replacementSessionId: string | null;
}

export interface SidebarSectionSessionCreateCommandPayload {
  readonly sessionId: string;
  readonly input: SidebarSectionSessionCreateInput;
}

export type SidebarSectionCreateCommandInput =
  OperationIdentifiedCommand<SidebarSectionCreateCommandPayload>;
export type SidebarSectionRenameCommandInput =
  OperationIdentifiedCommand<SidebarSectionRenameCommandPayload>;
export type SidebarSectionDeleteCommandInput =
  OperationIdentifiedCommand<SidebarSectionRevisionCommandPayload>;
export type SidebarSectionRestoreCommandInput =
  OperationIdentifiedCommand<SidebarSectionRevisionCommandPayload>;
export type SidebarSectionMoveItemCommandInput =
  OperationIdentifiedCommand<SidebarSectionMoveItemInput>;
export type SidebarSectionReorderCommandInput = OperationIdentifiedCommand<{
  readonly sectionIds: readonly string[];
}>;
export type SidebarSectionItemsReorderCommandInput = OperationIdentifiedCommand<{
  readonly sectionId: string;
  readonly items: readonly {
    readonly placementId: string;
    readonly expectedRevision: number;
    readonly expectedRankKey: number;
  }[];
}>;
export type SidebarSectionSessionsReorderCommandInput =
  OperationIdentifiedCommand<SidebarSectionSessionsReorderCommandPayload>;
export type SidebarSectionSessionsArchiveCommandInput =
  OperationIdentifiedCommand<SidebarSectionSessionsArchiveCommandPayload>;
export type SidebarSectionSessionCreateCommandInput =
  OperationIdentifiedCommand<SidebarSectionSessionCreateCommandPayload>;

export type BuiltinSidebarReorderCommandInput = OperationIdentifiedCommand<{
  readonly lane: BuiltinSidebarLane;
  readonly expectedOrderRevision: string;
  readonly itemIds: readonly string[];
}>;

export type BuiltinSidebarProjectPriorityCommandInput = OperationIdentifiedCommand<{
  readonly lane: Exclude<BuiltinSidebarLane, "pinned_sessions">;
  readonly expectedOrderRevision: string;
  readonly projectIds: readonly string[];
}>;
