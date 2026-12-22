import { localProjectSourceRoots } from "../../shared/project-sources";
import type { Project } from "./types";
import type { ProjectAppearance } from "../../shared/project-appearance";

export interface NewChatProjectSelectorOption {
  id: string;
  label: string;
  appearance: ProjectAppearance;
  description: string | null;
  primaryWorkspaceRoot: string | null;
  searchText: string;
}

function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase();
}

function getPrimaryWorkspaceRoot(project: Project): string | null {
  return (
    project.primaryWorkspaceRoot?.trim() ||
    localProjectSourceRoots(project.sources)[0]?.trim() ||
    null
  );
}

export function formatNewChatProjectSelectorOption(project: Project): NewChatProjectSelectorOption {
  const label = project.name.trim() || project.id;
  const primaryWorkspaceRoot = getPrimaryWorkspaceRoot(project);
  const description = primaryWorkspaceRoot || project.description.trim() || null;
  const searchText = normalizeSearchText(
    [project.id, project.name, project.description, primaryWorkspaceRoot ?? ""].join(" "),
  );

  return {
    id: project.id,
    label,
    appearance: project.appearance,
    description,
    primaryWorkspaceRoot,
    searchText,
  };
}

export function buildNewChatProjectSelectorOptions(
  projects: readonly Project[],
): NewChatProjectSelectorOption[] {
  return projects.map(formatNewChatProjectSelectorOption);
}

/**
 * The order people choose a Project in: the one they are in, then the ones they used last, then the
 * sidebar's own order. Choosing without moving therefore keeps the current Project.
 */
export function orderProjectsForChoice<Project extends { readonly id: string }>(
  projects: readonly Project[],
  currentProjectId: string | null,
  recentProjectIds: readonly string[],
): Project[] {
  const rank = new Map<string, number>();
  for (const id of currentProjectId ? [currentProjectId, ...recentProjectIds] : recentProjectIds)
    if (!rank.has(id)) rank.set(id, rank.size);
  const rankOf = (project: Project) => rank.get(project.id) ?? rank.size;
  return projects.toSorted((left, right) => rankOf(left) - rankOf(right));
}

/**
 * The options a search finds, best first: names that start with it, names with a word that does,
 * names that contain it, then matches in the description or folder. A folder many Projects share
 * therefore never puts another Project ahead of the one that was named.
 */
export function filterNewChatProjectSelectorOptions(
  options: readonly NewChatProjectSelectorOption[],
  search: string,
): NewChatProjectSelectorOption[] {
  const query = normalizeSearchText(search);
  if (!query) return [...options];
  const rankOf = (option: NewChatProjectSelectorOption) => {
    const name = normalizeSearchText(option.label);
    if (name.startsWith(query)) return 0;
    if (name.split(/[\s\-_./]+/).some((word) => word.startsWith(query))) return 1;
    return name.includes(query) ? 2 : 3;
  };
  return options
    .filter((option) => option.searchText.includes(query))
    .toSorted((left, right) => rankOf(left) - rankOf(right));
}

export function resolveSelectedNewChatProjectSelectorOption(
  options: readonly NewChatProjectSelectorOption[],
  selectedProjectId: string | null,
): NewChatProjectSelectorOption | null {
  if (!selectedProjectId) return null;
  return options.find((option) => option.id === selectedProjectId) ?? null;
}
