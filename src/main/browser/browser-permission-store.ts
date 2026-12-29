import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import { makeDurableFile, type DurableFileError } from "../durable-file";
import {
  BROWSER_SITE_PERMISSION_NAMES,
  type BrowserSitePermissionName,
} from "../../shared/browser/browser-permissions";

const DecisionSchema = z
  .object({
    origin: z.string().refine((value) => permissionOrigin(value) === value),
    permission: z.enum(BROWSER_SITE_PERMISSION_NAMES),
    state: z.enum(["allow", "block"]),
  })
  .strict();
const StoreSchema = z
  .object({
    schemaVersion: z.literal(1),
    decisions: z.array(DecisionSchema).max(10_000),
  })
  .strict();
type Decision = z.infer<typeof DecisionSchema>;

export interface BrowserPermissionStore {
  /** Synchronous snapshot for Electron's permission-check callback. */
  readonly get: (
    origin: string,
    permission: BrowserSitePermissionName,
  ) => Decision["state"] | undefined;
  readonly set: (
    origin: string,
    permissions: readonly BrowserSitePermissionName[],
    state: Decision["state"],
  ) => Effect.Effect<void, DurableFileError>;
  readonly reset: (
    origin: string,
    permission?: BrowserSitePermissionName,
  ) => Effect.Effect<void, DurableFileError>;
}

/** Opaque origins cannot retain permission grants. */
export function permissionOrigin(value: string): string | null {
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

const decisionKey = (origin: string, permission: BrowserSitePermissionName) =>
  `${origin}\0${permission}`;

type Decisions = ReadonlyMap<string, Decision>;

const decodeDecisions = (contents: string): Decisions =>
  new Map(
    StoreSchema.parse(JSON.parse(contents)).decisions.map((decision) => [
      decisionKey(decision.origin, decision.permission),
      decision,
    ]),
  );

const encodeDecisions = (decisions: Decisions): string =>
  JSON.stringify(StoreSchema.parse({ schemaVersion: 1, decisions: [...decisions.values()] }));

export const makeBrowserPermissionStore = Effect.fnUntraced(function* (
  filePath: string,
): Effect.fn.Return<BrowserPermissionStore, DurableFileError, FileSystem.FileSystem | Scope.Scope> {
  const file = yield* makeDurableFile<Decisions>({
    filePath,
    empty: () => new Map(),
    decode: decodeDecisions,
    encode: encodeDecisions,
  });
  return {
    get: (origin, permission) => file.current().get(decisionKey(origin, permission))?.state,
    set: (origin, permissions, state) =>
      Effect.asVoid(
        file.commit((decisions) => {
          const next = new Map(decisions);
          for (const permission of permissions)
            next.set(decisionKey(origin, permission), { origin, permission, state });
          return next;
        }),
      ),
    reset: (origin, permission) =>
      Effect.asVoid(
        file.commit(
          (decisions) =>
            new Map(
              [...decisions].filter(
                ([, decision]) =>
                  decision.origin !== origin ||
                  (permission !== undefined && decision.permission !== permission),
              ),
            ),
        ),
      ),
  };
});
