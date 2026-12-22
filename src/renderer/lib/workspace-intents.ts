import type {
  SidebarSectionItem,
  SidebarSectionItemPlacement,
  SidebarSectionItemRef,
  SidebarSectionSummary,
} from "../../shared/sidebar-sections";
import type {
  CodexSidebarSnapshot,
  CodexSidebarThreadItem,
  Project,
  ProjectSessionSummary,
} from "../../shared/types";
import { awaitsIntent, createCacheIntents, type LocalIntent } from "./local-intents";

/** Where an item goes among the custom Sections; no Section returns it to its built-in lane. */
export interface SectionPlace {
  readonly sectionId: string | null;
  readonly placement: SidebarSectionItemPlacement;
}

/** What a gesture does to one chat. */
export interface ChatChange {
  readonly kind: "session";
  /** The chat as its reader saw it, for the lists it joins. */
  readonly seen: ProjectSessionSummary;
  /** The Section it was in; undefined while no list has said. */
  readonly seenSectionId: string | null | undefined;
  readonly patch: Partial<ProjectSessionSummary>;
  readonly place?: SectionPlace;
}

type SectionProject = Extract<SidebarSectionItem, { kind: "project" }>["project"];
export type ProjectPin = Pick<Project, "pinned" | "pinnedOrder">;

/** What a gesture does to one Project. */
export interface ProjectChange {
  readonly kind: "project";
  readonly seen: SectionProject;
  readonly pin?: ProjectPin;
  readonly place?: SectionPlace;
}

export type SectionChange =
  | { readonly kind: "add"; readonly section: SidebarSectionSummary }
  | { readonly kind: "rename"; readonly sectionId: string; readonly name: string }
  | { readonly kind: "delete"; readonly sectionId: string }
  | { readonly kind: "order"; readonly sectionIds: readonly string[] };

/** One gesture on the workspace's chats, Projects and Sections, shown whole or taken back whole. */
export interface WorkspaceChange {
  readonly items: readonly (ChatChange | ProjectChange)[];
  readonly section?: SectionChange;
}

export type WorkspaceIntent = LocalIntent<WorkspaceChange>;
export type WorkspaceIntents = readonly WorkspaceIntent[];

/** The gestures shown over one cache's chat, Project and Section reads. */
export const { storeFor: workspaceIntentsFor, useIntents: useWorkspaceIntents } =
  createCacheIntents<WorkspaceChange>();

interface PlacedChat {
  readonly chat: ProjectSessionSummary;
  readonly sectionId: string | null | undefined;
}

/** What the gestures a read has not caught up with do to one chat, together. */
export interface PendingChat {
  readonly before: PlacedChat;
  readonly after: PlacedChat;
  readonly patch: Partial<ProjectSessionSummary>;
  /** Where the last of them puts it, when one places it. */
  readonly place: SectionPlace | undefined;
}

/** Every chat changed by gestures a read through `revision` does not show yet. */
export function pendingChats(
  intents: WorkspaceIntents,
  revision: number,
): ReadonlyMap<string, PendingChat> {
  const chats = new Map<string, PendingChat>();
  for (const intent of intents) {
    if (!awaitsIntent(intent, revision)) continue;
    for (const item of intent.change.items) {
      if (item.kind !== "session") continue;
      const { seen, seenSectionId } = item;
      const earlier = chats.get(seen.id);
      const before = earlier?.before ?? { chat: seen, sectionId: seenSectionId };
      const patch = { ...earlier?.patch, ...item.patch };
      const place = item.place ?? earlier?.place;
      chats.set(seen.id, {
        before,
        after: {
          chat: { ...before.chat, ...patch },
          sectionId: place ? place.sectionId : before.sectionId,
        },
        patch,
        place,
      });
    }
  }
  return chats;
}

/** A chat's opened record shows a gesture only until Core answers, which updates the record. */
export function presentChatDetail<Chat extends ProjectSessionSummary>(
  chat: Chat,
  intents: WorkspaceIntents,
): Chat {
  const pending = pendingChats(intents, Number.POSITIVE_INFINITY).get(chat.id);
  return pending ? { ...chat, ...pending.patch } : chat;
}

/** Projects with the pins their reader just changed. */
export function presentProjectIntents<Row extends Pick<Project, "id"> & ProjectPin>(
  projects: readonly Row[],
  revision: number,
  intents: WorkspaceIntents,
): readonly Row[] {
  const pins = new Map<string, ProjectPin>();
  for (const intent of intents) {
    if (!awaitsIntent(intent, revision)) continue;
    for (const item of intent.change.items)
      if (item.kind === "project" && item.pin) pins.set(item.seen.projectId, item.pin);
  }
  if (pins.size === 0) return projects;
  return projects.map((project) => {
    const pin = pins.get(project.id);
    return pin ? { ...project, ...pin } : project;
  });
}

/** The desktop's own thread rows with what the reader just did to their chats. */
export function presentSidebarSnapshotIntents(
  snapshot: CodexSidebarSnapshot,
  intents: WorkspaceIntents,
): CodexSidebarSnapshot {
  const chats = pendingChats(intents, snapshot.revision ?? 0);
  if (chats.size === 0) return snapshot;
  let changed = false;
  const items = snapshot.items.map((item): CodexSidebarThreadItem => {
    const pending = item.sessionId ? chats.get(item.sessionId) : undefined;
    if (!pending) return item;
    changed = true;
    const { patch } = pending;
    const next = { ...item };
    if (patch.displayTitle !== undefined) next.title = patch.displayTitle;
    if (patch.pinned !== undefined) next.pinned = patch.pinned;
    if (patch.pinnedOrder !== undefined) next.pinnedOrder = patch.pinnedOrder;
    if (patch.unread !== undefined) next.unread = patch.unread;
    if (patch.snoozedUntil !== undefined) next.snoozedUntil = patch.snoozedUntil;
    if (patch.snoozedAt !== undefined) next.snoozedAt = patch.snoozedAt;
    if (patch.wokeAt !== undefined) next.wokeAt = patch.wokeAt;
    if (patch.settledAt !== undefined) next.settledAt = patch.settledAt;
    if (patch.archived !== undefined) next.archived = patch.archived;
    if (patch.projectId !== undefined) {
      next.projectId = patch.projectId;
      next.projectless = patch.projectId === null;
    }
    return next;
  });
  if (!changed) return snapshot;
  const shown = items.filter((item) => !item.archived);
  const pinnedNow = new Set(shown.filter((item) => item.pinned).map((item) => item.threadId));
  const pinnedBefore = new Set(snapshot.pinnedThreadIds);
  return {
    ...snapshot,
    items: shown,
    pinnedThreadIds: [
      ...snapshot.pinnedThreadIds.filter((threadId) => pinnedNow.has(threadId)),
      ...shown
        .filter((item) => item.pinned && !pinnedBefore.has(item.threadId))
        .map((item) => item.threadId),
    ],
  };
}

/** The position the desktop's own rows still have to read, for the gestures Core has answered. */
export function snapshotAwaitedPosition(
  snapshot: CodexSidebarSnapshot,
  intents: WorkspaceIntents,
): number | null {
  const revision = snapshot.revision ?? 0;
  const sessionIds = new Set(snapshot.items.map((item) => item.sessionId));
  const awaited = intents.flatMap(({ change, commitSeq }) =>
    commitSeq !== null &&
    commitSeq > revision &&
    change.items.some((item) => item.kind === "session" && sessionIds.has(item.seen.id))
      ? [commitSeq]
      : [],
  );
  return awaited.length > 0 ? Math.max(...awaited) : null;
}

export function sidebarSectionItemRef(item: SidebarSectionItem): SidebarSectionItemRef {
  return item.kind === "project"
    ? { kind: "project", projectId: item.project.projectId }
    : { kind: "session", sessionId: item.session.id };
}

export const sectionItemKey = (ref: SidebarSectionItemRef): string =>
  ref.kind === "session" ? `session:${ref.sessionId}` : `project:${ref.projectId}`;

/** One read of a Section list, with the store position it shows. */
export interface SectionRead<Row> {
  readonly items: readonly Row[];
  readonly projectionRevision: number;
}

/** Custom Sections in order, with the ones the reader just added, named, moved or removed. */
export function presentSections(
  read: SectionRead<SidebarSectionSummary>,
  intents: WorkspaceIntents,
): readonly SidebarSectionSummary[] {
  let sections = read.items;
  const update = (sectionId: string, patch: Partial<SidebarSectionSummary>) => {
    // Core counts each of these changes in the revision the next one has to name.
    sections = sections.map((section) =>
      section.sectionId === sectionId
        ? { ...section, ...patch, revision: section.revision + 1 }
        : section,
    );
  };
  for (const intent of intents) {
    const { section: change } = intent.change;
    if (!change || !awaitsIntent(intent, read.projectionRevision)) continue;
    if (change.kind === "add") {
      if (!sections.some(({ sectionId }) => sectionId === change.section.sectionId))
        sections = [...sections, change.section].sort((a, b) => a.rankKey - b.rankKey);
    } else if (change.kind === "rename") update(change.sectionId, { name: change.name });
    else if (change.kind === "delete")
      sections = sections.filter(({ sectionId }) => sectionId !== change.sectionId);
    else {
      const rank = new Map(change.sectionIds.map((sectionId, index) => [sectionId, index]));
      for (const sectionId of change.sectionIds) update(sectionId, {});
      sections = [...sections]
        .map((section) => ({ section, rank: rank.get(section.sectionId) ?? rank.size }))
        .sort((a, b) => a.rank - b.rank)
        .map(({ section }) => section);
    }
  }
  return sections;
}

/** What one Section holds, with the items the reader just put in, moved, changed or took out. */
export function presentSectionItems(
  sectionId: string,
  read: SectionRead<SidebarSectionItem>,
  intents: WorkspaceIntents,
): readonly SidebarSectionItem[] {
  let items = read.items;
  for (const intent of intents) {
    if (!awaitsIntent(intent, read.projectionRevision)) continue;
    for (const change of intent.change.items) {
      const placementId = sectionItemKey(
        change.kind === "session"
          ? { kind: "session", sessionId: change.seen.id }
          : { kind: "project", projectId: change.seen.projectId },
      );
      const current = items.find((item) => item.placementId === placementId);
      const joins = change.place?.sectionId === sectionId;
      if (!current && !joins) continue;
      const others = items.filter((item) => item !== current);
      const base = current ?? { placementId, rankKey: 0, revision: 0 };
      const next: SidebarSectionItem =
        change.kind === "session"
          ? {
              placementId,
              rankKey: base.rankKey,
              revision: base.revision,
              kind: "session",
              session: {
                ...(current?.kind === "session" ? current.session : change.seen),
                ...change.patch,
              },
            }
          : {
              placementId,
              rankKey: base.rankKey,
              revision: base.revision,
              kind: "project",
              project: {
                ...(current?.kind === "project" ? current.project : change.seen),
                ...(change.pin ? { pinned: change.pin.pinned } : {}),
              },
            };
      const leaves =
        (change.place !== undefined && !joins) ||
        (next.kind === "session" && (next.session.archived || next.session.settledAt != null));
      if (leaves) items = others;
      else if (change.place) items = placeAmong(others, next, change.place.placement);
      else items = items.map((item) => (item === current ? next : item));
    }
  }
  return items;
}

function placeAmong(
  items: readonly SidebarSectionItem[],
  item: SidebarSectionItem,
  placement: SidebarSectionItemPlacement,
): readonly SidebarSectionItem[] {
  if (placement.kind === "start") return [item, ...items];
  if (placement.kind === "end") return [...items, item];
  const anchor = items.findIndex(
    ({ placementId }) => placementId === sectionItemKey(placement.item),
  );
  if (anchor < 0) return [...items, item];
  const index = placement.kind === "before" ? anchor : anchor + 1;
  return [...items.slice(0, index), item, ...items.slice(index)];
}

/** Whether a Section the reader just added has nothing in Core to wait for yet. */
export function sectionJustAdded(sectionId: string, intents: WorkspaceIntents): boolean {
  return intents.some(
    ({ change: { section } }) => section?.kind === "add" && section.section.sectionId === sectionId,
  );
}
