import type { ModGitInput } from "../../../../shared/mods/registry";

export interface ModGitSourceValues {
  readonly repository: string;
  readonly ref: string;
  readonly subdirectory: string;
}

export const EMPTY_MOD_GIT_SOURCE: ModGitSourceValues = {
  repository: "",
  ref: "",
  subdirectory: "",
};

const GITHUB_SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/u;
const GITHUB_TREE =
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/tree\/([^/\s]+)(?:\/(.+?))?\/?$/u;

/**
 * Reads what a person types for a Git source: `owner/repo`, a GitHub URL (including a
 * `/tree/<ref>/<folder>` link copied from the browser), or any HTTPS or SSH Git URL. Separate
 * fields win over what a tree link implies.
 */
export function parseModGitSource(values: ModGitSourceValues): ModGitInput | null {
  const repository = values.repository.trim();
  if (!repository) return null;
  const ref = values.ref.trim();
  const subdirectory = values.subdirectory.trim().replace(/^\.?\/+|\/+$/gu, "");
  const tree = GITHUB_TREE.exec(repository);
  const shorthand = GITHUB_SHORTHAND.exec(repository);
  const url = tree
    ? `https://github.com/${tree[1]}/${tree[2]}.git`
    : shorthand && !repository.includes(":")
      ? `https://github.com/${shorthand[1]}/${shorthand[2]}.git`
      : /^(?:https:\/\/|ssh:\/\/|git@)[^\s]+$/u.test(repository)
        ? repository
        : null;
  if (!url) return null;
  const effectiveRef = ref || tree?.[3] || "";
  const effectiveFolder = subdirectory || tree?.[4]?.replace(/\/+$/u, "") || "";
  return {
    url,
    ...(effectiveRef ? { ref: effectiveRef } : {}),
    ...(effectiveFolder ? { subdirectory: effectiveFolder } : {}),
  };
}

/** "owner/repo @ main · plugins/notes" for a reviewed Git source. */
export function modGitSourceLabel(source: {
  readonly url: string;
  readonly ref?: string | null;
  readonly subdirectory?: string | null;
}) {
  const github = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/u.exec(
    source.url,
  );
  const repository = github?.[1] ?? source.url;
  return [repository + (source.ref ? ` @ ${source.ref}` : ""), source.subdirectory]
    .filter(Boolean)
    .join(" · ");
}
