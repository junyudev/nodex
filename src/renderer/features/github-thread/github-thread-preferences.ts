import { persistedAtom } from "@/lib/maitai";
import { usePersistedPreference } from "@/lib/persisted-preference";
import { GITHUB_ACTIVITY_FILTERS, type GitHubActivityFilter } from "./github-thread-model";

/** How a reader likes GitHub activity, kept for every GitHub tab in every window. */
const activityFilterAtom = persistedAtom<GitHubActivityFilter>({
  debugLabel: "github-thread-activity-filter",
  storageKey: "nodex:github-thread-activity-filter:v1",
  defaultValue: "all",
  hydration: "eager",
  decode: (value) =>
    GITHUB_ACTIVITY_FILTERS.includes(value as GitHubActivityFilter)
      ? (value as GitHubActivityFilter)
      : "all",
});

/** Whether Files shows the changed files as a tree beside the diffs. */
const fileTreeOpenAtom = persistedAtom<boolean>({
  debugLabel: "github-thread-file-tree-open",
  storageKey: "nodex:github-thread-file-tree-open:v1",
  defaultValue: true,
  hydration: "eager",
  decode: (value) => value !== false,
});

export function useGitHubActivityFilter() {
  return usePersistedPreference(activityFilterAtom);
}

export function useGitHubFileTreeOpen() {
  return usePersistedPreference(fileTreeOpenAtom);
}
