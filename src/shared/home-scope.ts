/**
 * Which places Home shows, set place by place in two layers, as a mixer solos and mutes its
 * tracks. A muted place stays out of Home; while any place is soloed, the soloed places are the
 * only ones Home shows. A place is soloed or muted, never both.
 *
 * Muting is a standing arrangement: every place the person has not muted shows, including a
 * Project made later. Soloing is a focus for a while: releasing it returns Home to its mutes.
 * The window owns its scope; navigating never changes it.
 */
export interface HomeScope {
  /** The places Home shows alone while any are soloed, in the order they were soloed. */
  readonly solo: readonly HomeScopeMember[];
  /** The places Home leaves out while nothing is soloed, in the order they were muted. */
  readonly muted: readonly HomeScopeMember[];
}

/** One place a scope can hold: a Project by id, or `null` for the chats without a Project. */
export type HomeScopeMember = string | null;

/** Places soloed together, as the list of every place remembers recent choices. */
export type HomeSoloGroup = readonly HomeScopeMember[];

export const ALL_HOME_SCOPE: HomeScope = { solo: [], muted: [] };

/**
 * The places a scope shows, as a read of the Library asks for them: every place, only the chosen
 * ones, or every place except the muted ones. Its Projects are sorted, so one selection shares
 * one read whatever order the person set it in.
 */
export type HomeScopeFilter =
  | { readonly kind: "all" }
  | {
      readonly kind: "chosen";
      readonly projectIds: readonly string[];
      readonly projectless: boolean;
    }
  | {
      readonly kind: "except";
      readonly projectIds: readonly string[];
      /** The chats without a Project are left out too. */
      readonly projectless: boolean;
    };

/** Most recent first; only groups of several places, since one place is a single click. */
export const RECENT_HOME_SCOPE_LIMIT = 3;

function uniqueMembers(members: Iterable<HomeScopeMember>): HomeScopeMember[] {
  const unique: HomeScopeMember[] = [];
  for (const member of members) {
    if (member !== null && member.length === 0) continue;
    if (!unique.includes(member)) unique.push(member);
  }
  return unique;
}

function without(
  members: readonly HomeScopeMember[],
  removed: Iterable<HomeScopeMember>,
): HomeScopeMember[] {
  const gone = new Set(removed);
  return members.filter((member) => !gone.has(member));
}

/** A scope from its two layers; a place both soloed and muted stays soloed. */
export function homeScope(
  solo: Iterable<HomeScopeMember>,
  muted: Iterable<HomeScopeMember> = [],
): HomeScope {
  const soloed = uniqueMembers(solo);
  const mutedOnly = without(uniqueMembers(muted), soloed);
  return soloed.length === 0 && mutedOnly.length === 0
    ? ALL_HOME_SCOPE
    : { solo: soloed, muted: mutedOnly };
}

/** Whether Home shows every place: nothing soloed and nothing muted. */
export function homeScopeShowsAll(scope: HomeScope): boolean {
  return scope.solo.length === 0 && scope.muted.length === 0;
}

export function homeScopeSoloing(scope: HomeScope): boolean {
  return scope.solo.length > 0;
}

export function homeScopeSoloed(scope: HomeScope, member: HomeScopeMember): boolean {
  return scope.solo.includes(member);
}

export function homeScopeMuted(scope: HomeScope, member: HomeScopeMember): boolean {
  return scope.muted.includes(member);
}

/** Whether Home shows a place: soloed while any are, otherwise not muted. */
export function homeScopeIncludes(scope: HomeScope, member: HomeScopeMember): boolean {
  return scope.solo.length > 0 ? scope.solo.includes(member) : !scope.muted.includes(member);
}

/** The places a scope shows, in the order they are listed. */
export function homeScopeShownMembers(
  scope: HomeScope,
  everyMember: readonly HomeScopeMember[],
): readonly HomeScopeMember[] {
  return everyMember.filter((member) => homeScopeIncludes(scope, member));
}

/** The places a scope leaves out, in the order they are listed. */
export function homeScopeHiddenMembers(
  scope: HomeScope,
  everyMember: readonly HomeScopeMember[],
): readonly HomeScopeMember[] {
  return everyMember.filter((member) => !homeScopeIncludes(scope, member));
}

/** A scope always shows something; a change that would show nothing keeps the scope it had. */
function keepSomethingShown(
  scope: HomeScope,
  next: HomeScope,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  return everyMember.length > 0 && homeScopeShownMembers(next, everyMember).length === 0
    ? scope
    : next;
}

/** Shows a place alone: the other soloed places are released, and its own mute with them. */
export function soloHomeScope(scope: HomeScope, member: HomeScopeMember): HomeScope {
  return homeScope([member], without(scope.muted, [member]));
}

/** Solos places together, as a recent choice does, keeping the mutes of every other place. */
export function soloHomeScopeGroup(scope: HomeScope, group: HomeSoloGroup): HomeScope {
  return homeScope(group, without(scope.muted, group));
}

/**
 * Adds a place to the soloed ones, unmuting it, or releases it. Releasing the last soloed place
 * returns Home to its mutes.
 */
export function toggleHomeScopeSolo(scope: HomeScope, member: HomeScopeMember): HomeScope {
  return scope.solo.includes(member)
    ? homeScope(without(scope.solo, [member]), scope.muted)
    : homeScope([...scope.solo, member], without(scope.muted, [member]));
}

/** Mutes a place, releasing its solo; the last place in view stays. */
export function muteHomeScope(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  if (scope.muted.includes(member)) return scope;
  return keepSomethingShown(
    scope,
    homeScope(without(scope.solo, [member]), [...scope.muted, member]),
    everyMember,
  );
}

export function unmuteHomeScope(scope: HomeScope, member: HomeScopeMember): HomeScope {
  return homeScope(scope.solo, without(scope.muted, [member]));
}

/** Whether muting a place would leave Home showing something. */
export function homeScopeCanMute(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): boolean {
  return scope.muted.includes(member) || muteHomeScope(scope, member, everyMember) !== scope;
}

export function toggleHomeScopeMute(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  return scope.muted.includes(member)
    ? unmuteHomeScope(scope, member)
    : muteHomeScope(scope, member, everyMember);
}

/**
 * Brings a place into view: unmutes it and, while places are soloed, solos it with them. Once
 * every place is soloed, nothing needs to be.
 */
export function showInHomeScope(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  const muted = without(scope.muted, [member]);
  if (scope.solo.length === 0 || scope.solo.includes(member)) return homeScope(scope.solo, muted);
  const solo = [...scope.solo, member];
  return everyMember.every((candidate) => solo.includes(candidate))
    ? homeScope([], muted)
    : homeScope(solo, muted);
}

/** Takes a place out of view by muting it; the last place in view stays. */
export function hideFromHomeScope(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  return muteHomeScope(scope, member, everyMember);
}

/**
 * What the list of every place toggles: whether a place is in view, on the layer in force. While
 * places are soloed it solos the place with them or releases it; otherwise it mutes or unmutes it.
 */
export function toggleHomeScopeMember(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  if (!homeScopeIncludes(scope, member)) return showInHomeScope(scope, member, everyMember);
  return scope.solo.length > 0
    ? keepSomethingShown(scope, toggleHomeScopeSolo(scope, member), everyMember)
    : muteHomeScope(scope, member, everyMember);
}

/** The one Project a scope shows alone: exactly one Project soloed, without projectless chats. */
export function homeScopeSingleProjectId(scope: HomeScope): string | null {
  const [only, ...rest] = scope.solo;
  return rest.length === 0 && typeof only === "string" ? only : null;
}

/** What a read asks for to show the places of a scope. */
export function homeScopeFilter(scope: HomeScope): HomeScopeFilter {
  const layer = scope.solo.length > 0 ? scope.solo : scope.muted;
  if (layer.length === 0) return { kind: "all" };
  return {
    kind: scope.solo.length > 0 ? "chosen" : "except",
    projectIds: layer.filter((member): member is string => member !== null).toSorted(),
    projectless: layer.includes(null),
  };
}

/** Identifies the places a filter shows, so two scopes that show the same places share it. */
export function homeScopeFilterKey(filter: HomeScopeFilter): string {
  if (filter.kind === "all") return "all";
  return JSON.stringify([filter.kind, filter.projectIds, filter.projectless]);
}

function memberKey(members: readonly HomeScopeMember[]): string {
  const projectIds = members.filter((member) => member !== null).toSorted();
  return JSON.stringify([projectIds, members.includes(null)]);
}

/** Identifies a scope by both layers, whatever order its places were set in. */
export function homeScopeKey(scope: HomeScope): string {
  return homeScopeShowsAll(scope)
    ? "all"
    : `solo:${memberKey(scope.solo)};muted:${memberKey(scope.muted)}`;
}

export function sameHomeScope(left: HomeScope, right: HomeScope): boolean {
  return homeScopeKey(left) === homeScopeKey(right);
}

export function sameHomeSoloGroup(left: HomeSoloGroup, right: HomeSoloGroup): boolean {
  return memberKey(left) === memberKey(right);
}

/**
 * What a stored scope shows now. A Project that left the list (archived, deleted, or not yet
 * read) drops out of both layers, and a solo left empty returns Home to its mutes. The stored
 * scope keeps its Projects, so a Project that comes back returns as it was.
 */
export function resolveHomeScope(
  scope: HomeScope,
  listedProjectIds: ReadonlySet<string>,
): HomeScope {
  const listed = (member: HomeScopeMember) => member === null || listedProjectIds.has(member);
  if (scope.solo.every(listed) && scope.muted.every(listed)) return scope;
  return homeScope(scope.solo.filter(listed), scope.muted.filter(listed));
}

/** Puts a solo of several places first among the recent ones; other scopes are not kept. */
export function rememberRecentHomeSolo(
  recent: readonly HomeSoloGroup[],
  scope: HomeScope,
): readonly HomeSoloGroup[] {
  if (scope.solo.length < 2) return recent;
  return [scope.solo, ...recent.filter((group) => !sameHomeSoloGroup(group, scope.solo))].slice(
    0,
    RECENT_HOME_SCOPE_LIMIT,
  );
}

function decodeMembers(value: unknown): HomeScopeMember[] {
  if (!Array.isArray(value)) return [];
  return uniqueMembers(
    value.filter(
      (member): member is HomeScopeMember => member === null || typeof member === "string",
    ),
  );
}

/** The places an earlier one-layer scope named, which it showed alone. */
function decodeChosenMembers(record: Record<string, unknown>): HomeScopeMember[] {
  const projectIds = decodeMembers(record.projectIds).filter((member) => member !== null);
  return record.projectless === true ? [...projectIds, null] : projectIds;
}

/** Reads a stored scope; anything malformed reads as null so the caller picks its default. */
export function decodeHomeScope(value: unknown): HomeScope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.solo) || Array.isArray(record.muted))
    return homeScope(decodeMembers(record.solo), decodeMembers(record.muted));
  if (record.kind === "all") return ALL_HOME_SCOPE;
  if (record.kind === "chosen") return homeScope(decodeChosenMembers(record));
  return null;
}

/** Reads a stored recent group, or an earlier recent scope; fewer than two places read as null. */
export function decodeHomeSoloGroup(value: unknown): HomeSoloGroup | null {
  const members = Array.isArray(value)
    ? decodeMembers(value)
    : typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "chosen"
      ? decodeChosenMembers(value as Record<string, unknown>)
      : [];
  return members.length > 1 ? members : null;
}
