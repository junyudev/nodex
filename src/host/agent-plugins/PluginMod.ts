import * as Effect from "effect/Effect";
import { MOD_MANIFEST_PATH, parseModManifest } from "../../shared/mods/manifest";
import type { PackageFiles } from "./PackageFiles";
import { readComponentJson, type Diagnose } from "./package-documents";

/**
 * Reads the package's Nodex contributions. A malformed manifest leaves the package usable by
 * Agents and adds nothing to Nodex, with each problem reported where it is.
 */
export const readPluginMod = Effect.fnUntraced(function* (files: PackageFiles, diagnose: Diagnose) {
  const document = yield* readComponentJson(
    files,
    MOD_MANIFEST_PATH,
    diagnose,
    "invalid-component",
    true,
  );
  if (!document) return null;
  const parsed = parseModManifest(document.value);
  if (parsed.status === "valid") return parsed.manifest;
  for (const issue of parsed.issues)
    diagnose({
      code: "invalid-mod",
      path: MOD_MANIFEST_PATH,
      ...(issue.field ? { field: issue.field } : {}),
      message: issue.message,
    });
  return null;
});
