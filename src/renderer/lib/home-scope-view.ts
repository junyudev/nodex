import { getIntl } from "@/lib/i18n";
import {
  ALL_HOME_SCOPE,
  homeScopeIncludes,
  homeScopeShownMembers,
  homeScopeSingleProjectId,
  hideFromHomeScope,
  showInHomeScope,
  soloHomeScope,
  type HomeScope,
  type HomeScopeMember,
} from "../../shared/home-scope";
import type { NativeContextMenuItem } from "../../shared/native-context-menu";
import { resolveSidebarGroupStatus, type SidebarGroupStatus } from "./sidebar-status";

/** What a place asks of its person right now, as its collapsed row would summarize it. */
export interface HomeScopePlaceActivity {
  readonly waiting: boolean;
  readonly unread: boolean;
  readonly running: boolean;
}

export function homeScopePlaceStatus(
  activity: HomeScopePlaceActivity | null,
): SidebarGroupStatus | null {
  if (!activity) return null;
  return resolveSidebarGroupStatus({
    needsAttention: activity.waiting,
    unread: activity.unread,
    running: activity.running,
  });
}

/**
 * Where a new chat starts: in the place the person is, when Home shows it, otherwise in the first
 * Project Home shows, or without a Project when it shows none. The sidebar's New chat and the New
 * chat shortcut share this rule.
 */
export function resolveHomeNewChatProjectId(
  scope: HomeScope,
  locationProjectId: string | null,
  everyMember: readonly HomeScopeMember[],
): string | null {
  if (homeScopeIncludes(scope, locationProjectId)) return locationProjectId;
  const shown = scope.solo.length > 0 ? scope.solo : homeScopeShownMembers(scope, everyMember);
  return shown.find((member): member is string => member !== null) ?? null;
}

/**
 * The Inbox the sidebar's Inbox entry opens: the one Project's own when the scope holds just that
 * Project, otherwise the Library Inbox, the narrowest Inbox that holds every place in view.
 */
export function homeScopeInboxProjectId(scope: HomeScope): string | null {
  return homeScopeSingleProjectId(scope);
}

/** A row names its chat's Project unless the scope shows that one Project alone. */
export function homeScopeRowNamesProject(scope: HomeScope, projectId: string | null): boolean {
  if (projectId === null) return false;
  return homeScopeSingleProjectId(scope) !== projectId;
}

/**
 * The place the window is in when Home's scope leaves it out: the sidebar still shows where the
 * person is, so the chat on screen keeps a row and a Project Scene keeps its Project, until they
 * move on. Null when Home already shows it.
 */
export function resolveHomeScopeVisit(
  scope: HomeScope,
  location: { readonly projectId: string | null; readonly inPlace: boolean },
): { readonly member: HomeScopeMember } | null {
  if (!location.inPlace || homeScopeIncludes(scope, location.projectId)) return null;
  return { member: location.projectId };
}

export const HOME_SCOPE_MENU_ACTION_IDS = {
  only: "homeScope.only",
  show: "homeScope.show",
  hide: "homeScope.hide",
  all: "homeScope.all",
} as const;

type HomeScopeMenuActionId =
  (typeof HOME_SCOPE_MENU_ACTION_IDS)[keyof typeof HOME_SCOPE_MENU_ACTION_IDS];

/**
 * What a place's or chat's menu offers for Home's scope. A place, a Project or the chats without
 * one, can be soloed (`Show only`), muted (`Hide from Home`) or shown in Home again; a chat offers
 * its place alone. The one place still in view offers every Project instead, since hiding it
 * would leave nothing.
 */
export function buildHomeScopeMenuItems(
  scope: HomeScope,
  member: HomeScopeMember,
  subject: "place" | "chat",
  everyMember: readonly HomeScopeMember[],
): NativeContextMenuItem[] {
  const intl = getIntl();
  const shown = homeScopeShownMembers(scope, everyMember);
  if (shown.length === 1 && shown[0] === member) {
    return [
      {
        id: HOME_SCOPE_MENU_ACTION_IDS.all,
        label: intl.formatMessage({
          id: "lib.homeScopeView.showAllProjects",
          defaultMessage: "Show all projects",
        }),
        iconKey: "folder",
      },
    ];
  }
  const only: NativeContextMenuItem = {
    id: HOME_SCOPE_MENU_ACTION_IDS.only,
    label:
      member === null
        ? intl.formatMessage({
            id: "lib.homeScopeView.showOnlyProjectless",
            defaultMessage: "Show only chats without a project",
          })
        : subject === "place"
          ? intl.formatMessage({
              id: "lib.homeScopeView.showOnlyProject",
              defaultMessage: "Show only this project",
            })
          : intl.formatMessage({
              id: "lib.homeScopeView.showOnlyChatProject",
              defaultMessage: "Show only this chat's project",
            }),
    iconKey: "project",
  };
  if (subject === "chat") return [only];
  return homeScopeIncludes(scope, member)
    ? [
        only,
        {
          id: HOME_SCOPE_MENU_ACTION_IDS.hide,
          label: intl.formatMessage({
            id: "lib.homeScopeView.hideFromHome",
            defaultMessage: "Hide from Home",
          }),
          iconKey: "hide",
        },
      ]
    : [
        only,
        {
          id: HOME_SCOPE_MENU_ACTION_IDS.show,
          label: intl.formatMessage({
            id: "lib.homeScopeView.showInHome",
            defaultMessage: "Show in Home",
          }),
          iconKey: "show",
        },
      ];
}

/** The scope a menu action leads to, or null for an action that is not about the scope. */
export function applyHomeScopeMenuAction(
  scope: HomeScope,
  member: HomeScopeMember,
  actionId: string,
  everyMember: readonly HomeScopeMember[],
): HomeScope | null {
  switch (actionId as HomeScopeMenuActionId) {
    case HOME_SCOPE_MENU_ACTION_IDS.only:
      return soloHomeScope(scope, member);
    case HOME_SCOPE_MENU_ACTION_IDS.hide:
      return hideFromHomeScope(scope, member, everyMember);
    case HOME_SCOPE_MENU_ACTION_IDS.show:
      return showInHomeScope(scope, member, everyMember);
    case HOME_SCOPE_MENU_ACTION_IDS.all:
      return ALL_HOME_SCOPE;
    default:
      return null;
  }
}

/**
 * Where the places sat when the person last changed Home's scope from one of them: in view, or
 * folded among the hidden ones. Until they leave the sidebar each place keeps that list, so a
 * switch they clicked stays under the pointer and the row beside it does not slide in.
 */
export interface HomePlaceHold {
  /** The scope the person's change led to; a scope chosen any other way is a new list. */
  readonly scopeKey: string;
  readonly listed: ReadonlySet<HomeScopeMember>;
  readonly hidden: ReadonlySet<HomeScopeMember>;
}

/** Whether a place sits among the places in view: where a hold keeps it, otherwise where Home shows it. */
export function homePlaceListed(
  member: HomeScopeMember,
  shown: boolean,
  hold: HomePlaceHold | null,
): boolean {
  if (hold?.listed.has(member)) return true;
  if (hold?.hidden.has(member)) return false;
  return shown;
}
