import { getIntl, type IntlShape } from "@/lib/i18n";
import { asciiSlug } from "../../../shared/ascii-name";
import { agentDefinition, agentDefinitions } from "../../../shared/agents/registry";
import type {
  SkillAgentAvailability,
  SkillInventoryEntry,
  SkillInventorySnapshot,
  SkillLocation,
  SkillReader,
} from "../../../shared/skill-inventory";

/** An Agent as its skills name it: Claude rather than Claude Code. */
export function skillAgentLabel(driver: string): string {
  const definition = agentDefinition(driver);
  return definition.attributionLabel ?? definition.label;
}

/** A directory as a person would write it: the home folder becomes `~`. */
export function displaySkillDirectory(directory: string): string {
  return directory
    .replace(/^(?:\/Users|\/home)\/[^/]+(?=\/|$)/u, "~")
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/u, "~");
}

/**
 * A folder as its header names it. A Project's folders read from the Project's own directory
 * (`nodex/.agents/skills`), since the path above it says nothing about who can use the skills.
 */
export function displaySkillLocation(location: Pick<SkillLocation, "directory" | "scope">): string {
  if (location.scope !== "project") return displaySkillDirectory(location.directory);
  const separator = location.directory.includes("\\") ? "\\" : "/";
  const segments = location.directory.split(separator).filter(Boolean);
  return segments.length > 3
    ? segments.slice(-3).join(separator)
    : displaySkillDirectory(location.directory);
}

/** What a location is, in the user's words; the directory itself is shown beside it. */
export function skillLocationKind(
  location: Pick<SkillLocation, "scope">,
  intl: IntlShape = getIntl(),
): string {
  if (location.scope === "user")
    return intl.formatMessage({
      id: "skills.skillPresentation.personal",
      defaultMessage: "Personal",
    });
  if (location.scope === "project")
    return intl.formatMessage({
      id: "skills.skillPresentation.project",
      defaultMessage: "Project",
    });
  if (location.scope === "plugin")
    return intl.formatMessage({
      id: "skills.skillPresentation.plugin",
      defaultMessage: "Plugin",
    });
  return intl.formatMessage({
    id: "skills.skillPresentation.builtIn",
    defaultMessage: "Built in",
  });
}

const settingsOrder = (driver: string) => {
  const index = agentDefinitions.indexOf(agentDefinition(driver));
  return index < 0 ? agentDefinitions.length : index;
};

/** Agents in their settings order, so marks keep one order everywhere. */
export function orderSkillReaders<Reader extends SkillReader>(
  readers: readonly Reader[],
): readonly Reader[] {
  return readers.toSorted(
    (a, b) =>
      settingsOrder(a.agent) - settingsOrder(b.agent) || a.instanceId.localeCompare(b.instanceId),
  );
}

export function skillReaderNames(readers: readonly SkillReader[]): string[] {
  return [...new Set(orderSkillReaders(readers).map((reader) => skillAgentLabel(reader.agent)))];
}

export function describeSkillReaders(
  readers: readonly SkillReader[],
  intl: IntlShape = getIntl(),
): string {
  const agents = skillReaderNames(readers);
  if (agents.length === 0)
    return intl.formatMessage({
      id: "skills.skillPresentation.noReaders",
      defaultMessage: "No Agent reads this folder",
    });
  return intl.formatMessage(
    {
      id: "skills.skillPresentation.readers",
      defaultMessage: "{readers} {count, plural, one {reads} other {read}} this folder",
    },
    { readers: intl.formatList(agents), count: agents.length },
  );
}

/** One sentence on what an Agent makes of a skill, for the mark's tooltip. */
export function describeSkillAvailability(
  agent: SkillAgentAvailability,
  intl: IntlShape = getIntl(),
): string {
  const name = skillAgentLabel(agent.agent);
  if (agent.discovery === "shadowed") {
    return intl.formatMessage(
      {
        id: "skills.skillPresentation.shadowed",
        defaultMessage: "{agent} uses another skill with this name instead",
      },
      { agent: name },
    );
  }
  if (agent.state === "disabled")
    return intl.formatMessage(
      { id: "skills.skillPresentation.disabled", defaultMessage: "Off for {agent}" },
      { agent: name },
    );
  if (agent.state === "unknown")
    return intl.formatMessage(
      { id: "skills.skillPresentation.reads", defaultMessage: "{agent} reads this folder" },
      { agent: name },
    );
  return intl.formatMessage(
    { id: "skills.skillPresentation.enabled", defaultMessage: "On for {agent}" },
    { agent: name },
  );
}

export interface SkillListGroup {
  readonly location: SkillLocation;
  readonly skills: readonly SkillInventoryEntry[];
}

const SCOPE_ORDER = { project: 0, user: 1, plugin: 2, system: 3 } as const;

/**
 * Locations in reading order: the project's folders, personal ones, then what plugins and the
 * Agents ship. A search keeps only matching skills and drops the folders it empties.
 */
export function groupSkillLocations(
  snapshot: Pick<SkillInventorySnapshot, "locations">,
  search: string,
): { readonly groups: readonly SkillListGroup[]; readonly empty: readonly SkillLocation[] } {
  const query = search.trim().toLowerCase();
  const ordered = snapshot.locations.toSorted(
    (a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] || a.directory.localeCompare(b.directory),
  );
  const groups: SkillListGroup[] = [];
  const empty: SkillLocation[] = [];
  for (const location of ordered) {
    const skills = location.skills
      .filter(
        (skill) =>
          query.length === 0 ||
          skill.name.toLowerCase().includes(query) ||
          skill.description.toLowerCase().includes(query),
      )
      .toSorted((a, b) => a.name.localeCompare(b.name));
    if (skills.length > 0) groups.push({ location, skills });
    else if (query.length === 0 && location.writable) empty.push(location);
  }
  return { groups, empty };
}

export function findSkill(
  snapshot: Pick<SkillInventorySnapshot, "locations"> | undefined,
  skillId: string,
): { readonly location: SkillLocation; readonly skill: SkillInventoryEntry } | null {
  let linked: { readonly location: SkillLocation; readonly skill: SkillInventoryEntry } | null =
    null;
  for (const location of snapshot?.locations ?? []) {
    const skill = location.skills.find((candidate) => candidate.id === skillId);
    if (!skill) continue;
    // A skill belongs to the folder it lives in; a folder that only links to it comes second.
    if (!(skillId in location.links)) return { location, skill };
    linked ??= { location, skill };
  }
  return linked;
}

/** Every skill once, though links list one skill under several folders. */
export function inventorySkills(
  snapshot: Pick<SkillInventorySnapshot, "locations">,
): SkillInventoryEntry[] {
  const skills = new Map<string, SkillInventoryEntry>();
  for (const location of snapshot.locations)
    for (const skill of location.skills) if (!skills.has(skill.id)) skills.set(skill.id, skill);
  return [...skills.values()];
}

/** A free directory name in a location: `base`, then `base-2`, `base-3`… */
export function availableSkillSlug(
  location: Pick<SkillLocation, "skills" | "links">,
  base: string,
): string {
  // A link takes its own name in the folder, whatever its skill's folder is called.
  const taken = new Set(
    location.skills.map((skill) =>
      (location.links[skill.id] ?? skill.directory).split(/[\\/]/u).at(-1)?.toLowerCase(),
    ),
  );
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Turns what a person typed as a name into a directory name, or null when nothing usable remains. */
export function skillSlugFromInput(input: string): string | null {
  return asciiSlug(input, { maxLength: 64 }) || null;
}
