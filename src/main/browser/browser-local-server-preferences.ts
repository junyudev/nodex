import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import {
  DEFAULT_BROWSER_LOCAL_SERVER_PREFERENCES,
  type BrowserLocalServerPreferences,
  type BrowserLocalServerPreferencesUpdate,
} from "../../shared/browser-sidebar";
import { makeDurableFile, type DurableFileError } from "../durable-file";

const MAX_EXPANDED_PROJECTS = 1_000;

const BrowserLocalServerPreferencesSchema = z
  .object({
    schemaVersion: z.literal(1),
    showMode: z.enum(["online", "all", "hidden"]),
    sortMode: z.enum(["recently-used", "origin"]),
    expandedProjectIds: z.array(z.string().trim().min(1).max(512)).max(MAX_EXPANDED_PROJECTS),
  })
  .strict();

const normalizeExpandedProjectIds = (values: readonly string[]): string[] =>
  [
    ...new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value.length > 0 && value.length <= 512),
    ),
  ].slice(-MAX_EXPANDED_PROJECTS);

const defaultPreferences = (): BrowserLocalServerPreferences => ({
  ...DEFAULT_BROWSER_LOCAL_SERVER_PREFERENCES,
  expandedProjectIds: [],
});

export interface BrowserLocalServerPreferencesRuntime {
  readonly snapshot: Effect.Effect<BrowserLocalServerPreferences>;
  readonly update: (
    input: BrowserLocalServerPreferencesUpdate,
  ) => Effect.Effect<BrowserLocalServerPreferences, DurableFileError>;
}

export const makeBrowserLocalServerPreferencesRuntime = Effect.fnUntraced(function* (
  filePath: string,
): Effect.fn.Return<
  BrowserLocalServerPreferencesRuntime,
  DurableFileError,
  FileSystem.FileSystem | Scope.Scope
> {
  const file = yield* makeDurableFile<BrowserLocalServerPreferences>({
    filePath,
    empty: defaultPreferences,
    decode: (contents) => {
      const { schemaVersion: _, ...preferences } = BrowserLocalServerPreferencesSchema.parse(
        JSON.parse(contents),
      );
      return preferences;
    },
    encode: (preferences) => `${JSON.stringify({ schemaVersion: 1, ...preferences }, null, 2)}\n`,
  });
  return {
    snapshot: Effect.sync(file.current),
    update: (input) =>
      file.commit((current) => ({
        showMode: input.showMode ?? current.showMode,
        sortMode: input.sortMode ?? current.sortMode,
        expandedProjectIds:
          input.expandedProjectIds === undefined
            ? current.expandedProjectIds
            : normalizeExpandedProjectIds(input.expandedProjectIds),
      })),
  };
});
