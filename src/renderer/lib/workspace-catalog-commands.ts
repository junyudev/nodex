import { createBoundedOperationId } from "../../shared/operation-identity";
import type {
  SidebarSectionArchiveInput,
  SidebarSectionCreateInput,
  SidebarSectionMoveItemInput,
  SidebarSectionRenameInput,
  SidebarSectionRevisionInput,
  SidebarSectionSessionCreateInput,
} from "../../shared/sidebar-sections";
import type {
  ProjectCreateInput,
  ProjectLifecycleInput,
  ProjectLifecycleMutationResult,
  ProjectOrderInput,
  ProjectPinnedInput,
  ProjectPinnedOrderInput,
  ProjectSession,
  ProjectSessionCreateInput,
  ProjectSessionPlacement,
  ProjectSessionPinnedInput,
  ProjectSessionRenameInput,
  ProjectSessionUnreadInput,
  ProjectSessionSettledInput,
  ProjectSessionSnoozeInput,
  ProjectSessionUpdateInput,
} from "../../shared/types";
import { createUuidV7 } from "../../shared/uuid-v7";
import { commitReceipt } from "./local-intents";
import {
  defineLocalCommitRendererCommand,
  invokeLocalCommitCommand,
  RendererCommandRejectedError,
} from "./renderer-command";

const receiptFenced = (presentation: "required" | "placeholder" | "pending") =>
  ({ kind: "receipt_fenced_projection", presentation }) as const;

export const workspaceCatalogCommandDefinitions = {
  projectCreate: defineLocalCommitRendererCommand({
    key: "workspace.project.create",
    channel: "projects:create",
    authority: "core",
    owner: "project-catalog",
    protocol: receiptFenced("placeholder"),
  }),
  projectReorder: defineLocalCommitRendererCommand({
    key: "workspace.project.reorder",
    channel: "projects:reorder",
    authority: "core",
    owner: "project-catalog",
    protocol: receiptFenced("pending"),
  }),
  projectSetPinned: defineLocalCommitRendererCommand({
    key: "workspace.project.set-pinned",
    channel: "projects:set-pinned",
    authority: "core",
    owner: "project-catalog",
    protocol: receiptFenced("pending"),
  }),
  projectSetPinnedOrder: defineLocalCommitRendererCommand({
    key: "workspace.project.set-pinned-order",
    channel: "projects:set-pinned-order",
    authority: "core",
    owner: "project-catalog",
    protocol: receiptFenced("pending"),
  }),
  projectSetLifecycle: defineLocalCommitRendererCommand({
    key: "workspace.project.set-lifecycle",
    channel: "projects:set-lifecycle",
    authority: "core",
    owner: "project-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionCreate: defineLocalCommitRendererCommand({
    key: "workspace.session.create",
    channel: "project-sessions:create",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("placeholder"),
  }),
  sessionEnsureDefaultDraft: defineLocalCommitRendererCommand({
    key: "workspace.session.ensure-default-draft",
    channel: "project-sessions:ensure-default-draft",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("placeholder"),
  }),
  sessionClaimDraft: defineLocalCommitRendererCommand({
    key: "workspace.session.claim-draft",
    channel: "project-sessions:claim-draft",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionUpdate: defineLocalCommitRendererCommand({
    key: "workspace.session.update",
    channel: "project-sessions:update",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionRename: defineLocalCommitRendererCommand({
    key: "workspace.session.rename",
    channel: "project-sessions:rename",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionDelete: defineLocalCommitRendererCommand({
    key: "workspace.session.delete",
    channel: "project-sessions:delete",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionPlace: defineLocalCommitRendererCommand({
    key: "workspace.session.place",
    channel: "project-sessions:place",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionSetPinned: defineLocalCommitRendererCommand({
    key: "workspace.session.set-pinned",
    channel: "project-sessions:set-pinned",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionArchive: defineLocalCommitRendererCommand({
    key: "workspace.session.archive",
    channel: "project-sessions:archive",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionUnarchive: defineLocalCommitRendererCommand({
    key: "workspace.session.unarchive",
    channel: "project-sessions:unarchive",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionRecordOpened: defineLocalCommitRendererCommand({
    key: "workspace.session.record-opened",
    channel: "project-sessions:record-opened",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionSetSnooze: defineLocalCommitRendererCommand({
    key: "workspace.session.set-snooze",
    channel: "project-sessions:set-snooze",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionMarkUnread: defineLocalCommitRendererCommand({
    key: "workspace.session.mark-unread",
    channel: "project-sessions:mark-unread",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionSetSettled: defineLocalCommitRendererCommand({
    key: "workspace.session.set-settled",
    channel: "project-sessions:set-settled",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionSettleIdle: defineLocalCommitRendererCommand({
    key: "workspace.session.settle-idle",
    channel: "project-sessions:settle-idle",
    authority: "core",
    owner: "workbench-session-catalog",
    protocol: receiptFenced("pending"),
  }),
  sessionResolveWait: defineLocalCommitRendererCommand({
    key: "workspace.session.resolve-wait",
    channel: "project-sessions:resolve-wait",
    authority: "core",
    owner: "session-waits",
    protocol: receiptFenced("pending"),
  }),
  sidebarCreate: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.create",
    channel: "sidebar-sections:create",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("placeholder"),
  }),
  sidebarRename: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.rename",
    channel: "sidebar-sections:rename",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarDelete: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.delete",
    channel: "sidebar-sections:delete",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarRestore: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.restore",
    channel: "sidebar-sections:restore",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarMoveItem: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.move-item",
    channel: "sidebar-sections:item:move",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarReorder: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.reorder",
    channel: "sidebar-sections:reorder",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarReorderSessions: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.reorder-sessions",
    channel: "sidebar-sections:sessions:reorder",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarArchiveSessions: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.archive-sessions",
    channel: "sidebar-sections:sessions:archive-all",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("pending"),
  }),
  sidebarCreateSession: defineLocalCommitRendererCommand({
    key: "workspace.sidebar-section.create-session",
    channel: "sidebar-sections:sessions:create",
    authority: "core",
    owner: "sidebar-sections-catalog",
    protocol: receiptFenced("placeholder"),
  }),
} as const;

const {
  projectCreate: projectCreateCommand,
  projectReorder: projectReorderCommand,
  projectSetPinned: projectSetPinnedCommand,
  projectSetPinnedOrder: projectSetPinnedOrderCommand,
  projectSetLifecycle: projectSetLifecycleCommand,
  sessionCreate: sessionCreateCommand,
  sessionEnsureDefaultDraft: sessionEnsureDefaultDraftCommand,
  sessionClaimDraft: sessionClaimDraftCommand,
  sessionUpdate: sessionUpdateCommand,
  sessionRename: sessionRenameCommand,
  sessionDelete: sessionDeleteCommand,
  sessionPlace: sessionPlaceCommand,
  sessionSetPinned: sessionSetPinnedCommand,
  sessionArchive: sessionArchiveCommand,
  sessionUnarchive: sessionUnarchiveCommand,
  sessionRecordOpened: sessionRecordOpenedCommand,
  sessionMarkUnread: sessionMarkUnreadCommand,
  sessionSetSettled: sessionSetSettledCommand,
  sessionSettleIdle: sessionSettleIdleCommand,
  sessionSetSnooze: sessionSetSnoozeCommand,
  sessionResolveWait: sessionResolveWaitCommand,
  sidebarCreate: sidebarCreateCommand,
  sidebarRename: sidebarRenameCommand,
  sidebarDelete: sidebarDeleteCommand,
  sidebarRestore: sidebarRestoreCommand,
  sidebarMoveItem: sidebarMoveItemCommand,
  sidebarReorder: sidebarReorderCommand,
  sidebarReorderSessions: sidebarReorderSessionsCommand,
  sidebarArchiveSessions: sidebarArchiveSessionsCommand,
  sidebarCreateSession: sidebarCreateSessionCommand,
} = workspaceCatalogCommandDefinitions;

const operation = (scope: string) => createBoundedOperationId(`renderer.${scope}`);

/** Commands whose change shows before Core answers name the store position that holds it. */
export const workspaceProjectCommands = {
  create: async (input: ProjectCreateInput) =>
    (
      await invokeLocalCommitCommand(projectCreateCommand, {
        operationId: operation("project.create"),
        payload: { projectId: createUuidV7(), input },
      })
    ).value,
  reorder: async (input: ProjectOrderInput) =>
    (
      await invokeLocalCommitCommand(projectReorderCommand, {
        operationId: operation("project.reorder"),
        payload: input,
      })
    ).value,
  setPinned: (projectId: string, input: ProjectPinnedInput) =>
    commitReceipt(
      invokeLocalCommitCommand(projectSetPinnedCommand, {
        operationId: operation("project.set-pinned"),
        payload: { projectId, ...input },
      }),
    ),
  setPinnedOrder: async (input: ProjectPinnedOrderInput) =>
    (
      await invokeLocalCommitCommand(projectSetPinnedOrderCommand, {
        operationId: operation("project.set-pinned-order"),
        payload: input,
      })
    ).value,
  setLifecycle: async (
    projectId: string,
    input: ProjectLifecycleInput,
  ): Promise<ProjectLifecycleMutationResult> => {
    try {
      return (
        await invokeLocalCommitCommand(projectSetLifecycleCommand, {
          operationId: operation("project.set-lifecycle"),
          payload: { projectId, ...input },
        })
      ).value;
    } catch (cause) {
      if (cause instanceof RendererCommandRejectedError && "outcome" in cause.result) {
        return cause.result.outcome as ProjectLifecycleMutationResult;
      }
      throw cause;
    }
  },
};

// Navigation can reach a proposed Session before Core has a row to rank.
const proposedSessions = new Map<string, Promise<ProjectSession>>();

export const workspaceSessionCommands = {
  create: async (input: ProjectSessionCreateInput) =>
    (
      await invokeLocalCommitCommand(sessionCreateCommand, {
        operationId: operation("session.create"),
        payload: { sessionId: createUuidV7(), input },
      })
    ).value,
  ensureDefaultDraft: (projectId: string | null, candidateSessionId = createUuidV7()) => {
    const confirmation = invokeLocalCommitCommand(sessionEnsureDefaultDraftCommand, {
      operationId: operation("session.ensure-default-draft"),
      payload: { candidateSessionId, projectId },
    })
      .then(({ value }) => value)
      .finally(() => {
        proposedSessions.delete(candidateSessionId);
      });
    proposedSessions.set(candidateSessionId, confirmation);
    return confirmation;
  },
  claimDraft: async (sessionId: string, words: string, withoutMods?: readonly string[]) =>
    (
      await invokeLocalCommitCommand(sessionClaimDraftCommand, {
        operationId: operation("session.claim-draft"),
        payload: { sessionId, words, ...(withoutMods?.length ? { withoutMods } : {}) },
      })
    ).value,
  update: async (sessionId: string, input: ProjectSessionUpdateInput) =>
    (
      await invokeLocalCommitCommand(sessionUpdateCommand, {
        operationId: operation("session.update"),
        payload: { sessionId, input },
      })
    ).value,
  rename: (sessionId: string, input: ProjectSessionRenameInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionRenameCommand, {
        operationId: operation("session.rename"),
        payload: { sessionId, input },
      }),
    ),
  delete: async (sessionId: string) =>
    (
      await invokeLocalCommitCommand(sessionDeleteCommand, {
        operationId: operation("session.delete"),
        payload: { sessionId },
      })
    ).value,
  place: async (sessionId: string, placement: ProjectSessionPlacement) =>
    (
      await invokeLocalCommitCommand(sessionPlaceCommand, {
        operationId: operation("session.place"),
        payload: { sessionId, placement },
      })
    ).value,
  setPinned: (sessionId: string, input: ProjectSessionPinnedInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionSetPinnedCommand, {
        operationId: operation("session.set-pinned"),
        payload: { sessionId, ...input },
      }),
    ),
  archive: (sessionId: string) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionArchiveCommand, {
        operationId: operation("session.archive"),
        payload: { sessionId },
      }),
    ),
  unarchive: (sessionId: string) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionUnarchiveCommand, {
        operationId: operation("session.unarchive"),
        payload: { sessionId },
      }),
    ),
  recordOpened: async (sessionId: string) => {
    const proposal = proposedSessions.get(sessionId);
    if (proposal && (await proposal.catch(() => null))?.id !== sessionId) return;
    await invokeLocalCommitCommand(sessionRecordOpenedCommand, {
      operationId: operation("session.record-opened"),
      payload: { sessionId },
    });
  },
  setSnooze: (sessionId: string, input: ProjectSessionSnoozeInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionSetSnoozeCommand, {
        operationId: operation("session.set-snooze"),
        payload: { sessionId, ...input },
      }),
    ),
  markUnread: (sessionId: string, input: ProjectSessionUnreadInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionMarkUnreadCommand, {
        operationId: operation("session.mark-unread"),
        payload: { sessionId, ...input },
      }),
    ),
  /** Settles every chat that asked nothing of this Member since `idleBefore` (Unix ms). */
  settleIdle: async (idleBefore: number) => {
    await invokeLocalCommitCommand(sessionSettleIdleCommand, {
      operationId: operation("session.settle-idle"),
      payload: { idleBefore },
    });
  },
  /** Settles the chat for this Member, or reopens it. */
  setSettled: (input: ProjectSessionSettledInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sessionSetSettledCommand, {
        operationId: operation("session.set-settled"),
        payload: input,
      }),
    ),
  /**
   * Stops one of a chat's Waits without waking the chat, dismissing a wake that could not reach it,
   * or sends that wake once more.
   */
  resolveWait: async (waitId: string, action: "stop" | "wake_again") => {
    await invokeLocalCommitCommand(sessionResolveWaitCommand, {
      operationId: operation("session.resolve-wait"),
      payload: { waitId, action },
    });
  },
};

export const workspaceSidebarCommands = {
  create: (sectionId: string, input: SidebarSectionCreateInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarCreateCommand, {
        operationId: operation("sidebar-section.create"),
        payload: { sectionId, input },
      }),
    ),
  rename: (sectionId: string, input: SidebarSectionRenameInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarRenameCommand, {
        operationId: operation("sidebar-section.rename"),
        payload: { sectionId, input },
      }),
    ),
  delete: (sectionId: string, input: SidebarSectionRevisionInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarDeleteCommand, {
        operationId: operation("sidebar-section.delete"),
        payload: { sectionId, ...input },
      }),
    ),
  restore: (sectionId: string, input: SidebarSectionRevisionInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarRestoreCommand, {
        operationId: operation("sidebar-section.restore"),
        payload: { sectionId, ...input },
      }),
    ),
  moveItem: (input: SidebarSectionMoveItemInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarMoveItemCommand, {
        operationId: operation("sidebar-section.move-item"),
        payload: input,
      }),
    ),
  reorder: (sectionIds: readonly string[]) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarReorderCommand, {
        operationId: operation("sidebar-section.reorder"),
        payload: { sectionIds },
      }),
    ),
  reorderSessions: async (sectionId: string, orderedSessionIds: readonly string[]) =>
    (
      await invokeLocalCommitCommand(sidebarReorderSessionsCommand, {
        operationId: operation("sidebar-section.reorder-sessions"),
        payload: { sectionId, orderedSessionIds },
      })
    ).value,
  archiveSessions: (sectionId: string, input?: SidebarSectionArchiveInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarArchiveSessionsCommand, {
        operationId: operation("sidebar-section.archive-sessions"),
        payload: {
          sectionId,
          input,
          replacementSessionId: input?.createReplacement ? createUuidV7() : null,
        },
      }),
    ),
  createSession: (input: SidebarSectionSessionCreateInput) =>
    commitReceipt(
      invokeLocalCommitCommand(sidebarCreateSessionCommand, {
        operationId: operation("sidebar-section.create-session"),
        payload: { sessionId: createUuidV7(), input },
      }),
    ),
};
