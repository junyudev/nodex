/**
 * Which Projects Home shows: every Project, or the ones a person chose. A chosen scope names its
 * Projects in the order they were chosen and whether chats without a Project come along, and it
 * always holds at least one of them. The window owns its scope; navigating never changes it.
 */
export type HomeScope =
  | { readonly kind: "all" }
  | {
      readonly kind: "chosen";
      readonly projectIds: readonly string[];
      readonly projectless: boolean;
    };

/** One place a scope can hold: a Project by id, or `null` for the chats without a Project. */
export type HomeScopeMember = string | null;

export const ALL_HOME_SCOPE: HomeScope = { kind: "all" };

/** Most recent first; only scopes of more than one place, since one place is a single click. */
export const RECENT_HOME_SCOPE_LIMIT = 3;

export function chosenHomeScope(members: Iterable<HomeScopeMember>): HomeScope {
  const projectIds: string[] = [];
  let projectless = false;
  for (const member of members) {
    if (member === null) projectless = true;
    else if (member.length > 0 && !projectIds.includes(member)) projectIds.push(member);
  }
  return projectIds.length === 0 && !projectless
    ? ALL_HOME_SCOPE
    : { kind: "chosen", projectIds, projectless };
}

export function homeScopeMembers(scope: HomeScope): readonly HomeScopeMember[] {
  if (scope.kind === "all") return [];
  return scope.projectless ? [...scope.projectIds, null] : scope.projectIds;
}

export function homeScopeIncludes(scope: HomeScope, projectId: HomeScopeMember): boolean {
  if (scope.kind === "all") return true;
  return projectId === null ? scope.projectless : scope.projectIds.includes(projectId);
}

/** Whether the person chose this place itself, as opposed to seeing it because Home shows all. */
export function homeScopeChose(scope: HomeScope, member: HomeScopeMember): boolean {
  return scope.kind === "chosen" && homeScopeIncludes(scope, member);
}

export function homeScopeOnly(member: HomeScopeMember): HomeScope {
  return chosenHomeScope([member]);
}

/** Adds a place to the scope, or takes it out; taking out the last place shows every Project. */
export function toggleHomeScopeMember(scope: HomeScope, member: HomeScopeMember): HomeScope {
  const members = homeScopeMembers(scope);
  return members.includes(member)
    ? chosenHomeScope(members.filter((candidate) => candidate !== member))
    : chosenHomeScope([...members, member]);
}

/**
 * Takes a place out of view. From every Project, Home then shows every other place there is; the
 * last place in view stays, since a scope always shows something.
 */
export function hideFromHomeScope(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  const shown = scope.kind === "all" ? everyMember : homeScopeMembers(scope);
  const rest = shown.filter((candidate) => candidate !== member);
  return rest.length === 0 ? scope : chosenHomeScope(rest);
}

/** Brings a place into view; once every place is in view again, Home shows every Project. */
export function showInHomeScope(
  scope: HomeScope,
  member: HomeScopeMember,
  everyMember: readonly HomeScopeMember[],
): HomeScope {
  if (scope.kind === "all") return scope;
  const shown = [...homeScopeMembers(scope), member];
  return everyMember.every((candidate) => shown.includes(candidate))
    ? ALL_HOME_SCOPE
    : chosenHomeScope(shown);
}

/** The places a scope leaves out, in the order they are listed. */
export function homeScopeHiddenMembers(
  scope: HomeScope,
  everyMember: readonly HomeScopeMember[],
): readonly HomeScopeMember[] {
  return everyMember.filter((member) => !homeScopeIncludes(scope, member));
}

/** The one Project a scope holds, when it holds exactly one Project and no projectless chats. */
export function homeScopeSingleProjectId(scope: HomeScope): string | null {
  return scope.kind === "chosen" && !scope.projectless && scope.projectIds.length === 1
    ? scope.projectIds[0]!
    : null;
}

export function homeScopeSize(scope: HomeScope): number {
  return homeScopeMembers(scope).length;
}

export function homeScopeKey(scope: HomeScope): string {
  if (scope.kind === "all") return "all";
  const ids = [...scope.projectIds].sort();
  return scope.projectless ? [...ids, "~projectless"].join("|") : ids.join("|");
}

export function sameHomeScope(left: HomeScope, right: HomeScope): boolean {
  return homeScopeKey(left) === homeScopeKey(right);
}

/** Projects are ordered in Home, but the same selection shares one data query. */
export function canonicalHomeScope(scope: HomeScope): HomeScope {
  return scope.kind === "all"
    ? ALL_HOME_SCOPE
    : { kind: "chosen", projectIds: scope.projectIds.toSorted(), projectless: scope.projectless };
}

/**
 * What a stored scope shows now. A Project that left the list (archived, deleted, or not yet
 * read) drops out, and a scope left empty shows every Project. The stored scope keeps its
 * Projects, so a Project that comes back returns to view.
 */
export function resolveHomeScope(
  scope: HomeScope,
  listedProjectIds: ReadonlySet<string>,
): HomeScope {
  if (scope.kind === "all") return scope;
  const projectIds = scope.projectIds.filter((projectId) => listedProjectIds.has(projectId));
  if (projectIds.length === scope.projectIds.length) return scope;
  return chosenHomeScope(scope.projectless ? [...projectIds, null] : projectIds);
}

/** Puts a scope first among the recent ones; single places and every Project are not kept. */
export function rememberRecentHomeScope(
  recent: readonly HomeScope[],
  scope: HomeScope,
): readonly HomeScope[] {
  if (homeScopeSize(scope) < 2) return recent;
  return [scope, ...recent.filter((candidate) => !sameHomeScope(candidate, scope))].slice(
    0,
    RECENT_HOME_SCOPE_LIMIT,
  );
}

/** Reads a stored scope; anything malformed reads as null so the caller picks its default. */
export function decodeHomeScope(value: unknown): HomeScope | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "all") return ALL_HOME_SCOPE;
  if (record.kind !== "chosen") return null;
  const projectIds = Array.isArray(record.projectIds)
    ? record.projectIds.filter((id): id is string => typeof id === "string")
    : [];
  const projectless = record.projectless === true;
  return chosenHomeScope(projectless ? [...projectIds, null] : projectIds);
}
