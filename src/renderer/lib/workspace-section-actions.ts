import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { toastFailure } from "./failure-toast";
import { getIntl } from "./i18n";
import type {
  SidebarSectionItem,
  SidebarSectionItemPlacement,
  SidebarSectionItemRef,
  SidebarSectionSummary,
} from "../../shared/sidebar-sections";
import type { Project, ProjectSession, ProjectWindow } from "../../shared/types";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  projectSessionToSummary,
  readPresentedChat,
  seedProjectSessionDetail,
} from "./project-session-query-cache";
import { queryKeys } from "./query-keys";
import {
  SIDEBAR_SECTION_ITEMS_QUERY_KEY,
  SIDEBAR_SECTION_LIST_QUERY_KEY,
} from "./sidebar-sections-api";
import { workspaceProjectCommands, workspaceSidebarCommands } from "./workspace-catalog-commands";
import {
  chatChanges,
  chatSubject,
  moveChatToSection,
  nextPinnedOrder,
  sectionSubject,
  type SectionPlaces,
} from "./workspace-chat-actions";
import {
  presentSectionItems,
  presentSections,
  sectionItemKey,
  sidebarSectionItemRef,
  workspaceIntentsFor,
  type ChatChange,
  type ProjectChange,
  type ProjectPin,
  type SectionPlace,
  type SectionRead,
} from "./workspace-intents";

/*
 * What a person does to their custom Sections and to the Projects they arrange. Each change shows
 * with the gesture wherever the sidebar lists it and is taken back if Core refuses it.
 */

/** Section commands name the revision they follow, so they reach Core one after another. */
const SECTIONS = "sections";
const projectSubject = (projectId: string) => `project:${projectId}`;

export const isActiveCustomSection = (section: SidebarSectionSummary): boolean =>
  section.kind === "custom" && section.lifecycle === "active";

const EMPTY_READ = { items: [], projectionRevision: 0 } as const;

/** The custom Sections as the sidebar shows them now. */
export function readShownSections(queryClient: QueryClient): readonly SidebarSectionSummary[] {
  const read =
    queryClient.getQueryData<SectionRead<SidebarSectionSummary>>(SIDEBAR_SECTION_LIST_QUERY_KEY) ??
    EMPTY_READ;
  return presentSections(
    { ...read, items: read.items.filter(isActiveCustomSection) },
    workspaceIntentsFor(queryClient).getSnapshot(),
  );
}

function shownItems(queryClient: QueryClient, sectionId: string): readonly SidebarSectionItem[] {
  const read =
    queryClient.getQueryData<SectionRead<SidebarSectionItem>>([
      ...SIDEBAR_SECTION_ITEMS_QUERY_KEY,
      sectionId,
    ]) ?? EMPTY_READ;
  return presentSectionItems(sectionId, read, workspaceIntentsFor(queryClient).getSnapshot());
}

const chatKey = (sessionId: string) => sectionItemKey({ kind: "session", sessionId });

/** Where these chats sit in their Sections, each before the next item that stays. */
export function readSectionPlaces(
  queryClient: QueryClient,
  sessionIds: readonly string[],
): SectionPlaces {
  const leaving = new Set(sessionIds.map(chatKey));
  const places = new Map<string, SectionPlace>();
  for (const sessionId of sessionIds) {
    const sectionId = readPresentedChat(queryClient, sessionId)?.sectionId;
    if (!sectionId) continue;
    const items = shownItems(queryClient, sectionId);
    const index = items.findIndex(({ placementId }) => placementId === chatKey(sessionId));
    const next = items.slice(index + 1).find(({ placementId }) => !leaving.has(placementId));
    places.set(sessionId, {
      sectionId,
      placement: next ? { kind: "before", item: sidebarSectionItemRef(next) } : { kind: "end" },
    });
  }
  return places;
}

/** The revision a command on this Section follows, counting the changes still on their way. */
function shownRevision(queryClient: QueryClient, section: SidebarSectionSummary): number {
  return (
    readShownSections(queryClient).find(({ sectionId }) => sectionId === section.sectionId)
      ?.revision ?? section.revision
  );
}

function projectChanges(
  queryClient: QueryClient,
  projectId: string,
  change: { readonly pin?: ProjectPin; readonly place?: SectionPlace },
): ProjectChange[] {
  const windows = queryClient.getQueryData<InfiniteData<ProjectWindow>>(
    queryKeys.projects.list(false),
  );
  const project = windows?.pages.flatMap(({ items }) => items).find(({ id }) => id === projectId);
  if (!project) return [];
  const { name, lifecycle, appearance, pinned } = project;
  return [{ kind: "project", seen: { projectId, name, lifecycle, appearance, pinned }, ...change }];
}

const UNPINNED: ProjectPin = { pinned: false, pinnedOrder: null };

/** Pins a Project after the ones already pinned, which takes it out of its Section, or unpins it. */
export function setProjectPinned(
  queryClient: QueryClient,
  projectId: string,
  pinned: boolean,
): Promise<Project | null> {
  return workspaceIntentsFor(queryClient).submit({
    change: {
      items: projectChanges(
        queryClient,
        projectId,
        pinned
          ? {
              pin: { pinned, pinnedOrder: nextPinnedOrder() },
              place: { sectionId: null, placement: { kind: "end" } },
            }
          : { pin: UNPINNED },
      ),
    },
    subjects: [projectSubject(projectId)],
    send: () => workspaceProjectCommands.setPinned(projectId, { pinned }),
  });
}

/** Says that a Project stays where it was; the sidebar already shows it there. */
export function reportProjectMoveFailure(cause: unknown): void {
  toastFailure(
    getIntl().formatMessage({
      id: "workbench.workbenchSessionSidebar.moveProjectFailed",
      defaultMessage: "Failed to move project to section",
    }),
    cause,
  );
}

export function reportProjectPinFailure(cause: unknown): void {
  toastFailure(
    getIntl().formatMessage({
      id: "workbench.codexSidebar.updateProjectPinFailed",
      defaultMessage: "Could not update project pin",
    }),
    cause,
  );
}

const refChanges = (queryClient: QueryClient, item: SidebarSectionItemRef, place: SectionPlace) =>
  // Whatever a Section holds, or gives back, is not pinned.
  item.kind === "session"
    ? chatChanges(queryClient, [item.sessionId], {
        patch: { pinned: false, pinnedOrder: null },
        place,
      })
    : projectChanges(queryClient, item.projectId, { pin: UNPINNED, place });

const refSubject = (item: SidebarSectionItemRef) =>
  item.kind === "session" ? chatSubject(item.sessionId) : projectSubject(item.projectId);

/** Moves a chat or Project into a Section, within it, or back to where it sits without one. */
export function moveToSection(
  queryClient: QueryClient,
  item: SidebarSectionItemRef,
  sectionId: string | null,
  placement: SidebarSectionItemPlacement = { kind: "end" },
): Promise<void> {
  if (item.kind === "session")
    return moveChatToSection(queryClient, item.sessionId, sectionId, placement);
  return workspaceIntentsFor(queryClient).submit({
    change: { items: refChanges(queryClient, item, { sectionId, placement }) },
    subjects: [refSubject(item), ...(sectionId ? [sectionSubject(sectionId)] : [])],
    send: () => workspaceSidebarCommands.moveItem({ item, sectionId, placement }),
  });
}

/** Adds a Section at the end, holding the chat or Project it was made for. */
export function createSection(
  queryClient: QueryClient,
  { name, initialItem }: { readonly name: string; readonly initialItem: SidebarSectionItemRef },
): Promise<SidebarSectionSummary> {
  const sectionId = createUuidV7();
  const place: SectionPlace = { sectionId, placement: { kind: "end" } };
  const lastRank = Math.max(0, ...readShownSections(queryClient).map(({ rankKey }) => rankKey));
  return workspaceIntentsFor(queryClient).submit({
    change: {
      items: refChanges(queryClient, initialItem, place),
      section: {
        kind: "add",
        section: {
          sectionId,
          kind: "custom",
          name,
          rankKey: lastRank + 1,
          revision: 1,
          lifecycle: "active",
          directItemCount: 1,
          effectiveSessionCount: initialItem.kind === "session" ? 1 : 0,
          hasWaiting: false,
          hasRunning: false,
          hasUnread: false,
        },
      },
    },
    subjects: [SECTIONS, sectionSubject(sectionId), refSubject(initialItem)],
    send: () => workspaceSidebarCommands.create(sectionId, { name, initialItem }),
  });
}

export function renameSection(
  queryClient: QueryClient,
  section: SidebarSectionSummary,
  name: string,
): Promise<SidebarSectionSummary> {
  const { sectionId } = section;
  const expectedRevision = shownRevision(queryClient, section);
  return workspaceIntentsFor(queryClient).submit({
    change: { items: [], section: { kind: "rename", sectionId, name } },
    subjects: [SECTIONS, sectionSubject(sectionId)],
    send: () => workspaceSidebarCommands.rename(sectionId, { name, expectedRevision }),
  });
}

/** What the items of a Section do when it goes away or comes back, in its order. */
const itemsPlacedBy = (
  queryClient: QueryClient,
  items: readonly SidebarSectionItem[],
  sectionId: string | null,
) =>
  items.flatMap((item): (ChatChange | ProjectChange)[] => {
    const place: SectionPlace = { sectionId, placement: { kind: "end" } };
    return item.kind === "session"
      ? chatChanges(queryClient, [item.session.id], { place })
      : projectChanges(queryClient, item.project.projectId, { place });
  });

/**
 * Removes a Section, whose chats and Projects return to their own places. The way back puts the
 * Section and what it held where they were, even before Core has removed it.
 */
export function deleteSection(
  queryClient: QueryClient,
  section: SidebarSectionSummary,
): { readonly deleted: Promise<unknown>; readonly restore: () => Promise<unknown> } {
  const { sectionId } = section;
  const store = workspaceIntentsFor(queryClient);
  const items = shownItems(queryClient, sectionId);
  const expectedRevision = shownRevision(queryClient, section);
  const subjects = [
    SECTIONS,
    sectionSubject(sectionId),
    ...items.map((item) =>
      item.kind === "session"
        ? chatSubject(item.session.id)
        : projectSubject(item.project.projectId),
    ),
  ];
  return {
    deleted: store.submit({
      change: {
        items: itemsPlacedBy(queryClient, items, null),
        section: { kind: "delete", sectionId },
      },
      subjects,
      send: () => workspaceSidebarCommands.delete(sectionId, { expectedRevision }),
    }),
    restore: () =>
      store.submit({
        change: {
          items: itemsPlacedBy(queryClient, items, sectionId),
          section: { kind: "add", section: { ...section, revision: expectedRevision + 2 } },
        },
        subjects,
        send: () =>
          workspaceSidebarCommands.restore(sectionId, { expectedRevision: expectedRevision + 1 }),
      }),
  };
}

/** Puts the Sections in this order, which names every one of them. */
export function orderSections(
  queryClient: QueryClient,
  sectionIds: readonly string[],
): Promise<void> {
  return workspaceIntentsFor(queryClient).submit({
    change: { items: [], section: { kind: "order", sectionIds } },
    subjects: [SECTIONS],
    send: () => workspaceSidebarCommands.reorder(sectionIds),
  });
}

/** Starts a chat at the head of a Section; it is listed there as soon as Core has it. */
export async function createChatInSection(
  queryClient: QueryClient,
  sectionId: string,
): Promise<ProjectSession> {
  const { value: session, commitSeq } = await workspaceSidebarCommands.createSession({ sectionId });
  seedProjectSessionDetail(queryClient, session);
  showChatInSection(queryClient, session, sectionId, commitSeq);
  return session;
}

function showChatInSection(
  queryClient: QueryClient,
  session: ProjectSession,
  sectionId: string,
  commitSeq: number,
) {
  workspaceIntentsFor(queryClient).show(
    {
      items: [
        {
          kind: "session",
          seen: projectSessionToSummary(session),
          seenSectionId: sectionId,
          patch: {},
          place: { sectionId, placement: { kind: "start" } },
        },
      ],
    },
    commitSeq,
  );
}

/** Archives every chat of a Section, and starts one in their place when the open one goes. */
export async function archiveSectionChats(
  queryClient: QueryClient,
  sectionId: string,
  sessionIds: readonly string[],
  createReplacement: boolean,
): Promise<ProjectSession | null> {
  const archivedAt = new Date().toISOString();
  let commitSeq = 0;
  const replacement = await workspaceIntentsFor(queryClient).submit({
    change: {
      items: chatChanges(queryClient, sessionIds, { patch: { archived: true, archivedAt } }),
    },
    subjects: [sectionSubject(sectionId), ...sessionIds.map(chatSubject)],
    send: async () => {
      const receipt = await workspaceSidebarCommands.archiveSessions(sectionId, {
        createReplacement,
      });
      ({ commitSeq } = receipt);
      return receipt;
    },
  });
  if (replacement) {
    seedProjectSessionDetail(queryClient, replacement);
    showChatInSection(queryClient, replacement, sectionId, commitSeq);
  }
  return replacement;
}
