import * as Effect from "effect/Effect";
import { MOD_MANIFEST_PATH, parseModManifest } from "../../shared/mods/manifest";
import type { PackageFiles } from "./PackageFiles";
import { readComponentJson, type Diagnose } from "./package-documents";

/**
 * Reads the package's Nodex contributions. Each part that Nodex cannot use is reported where it
 * is and left out. Agents can use the package even when its manifest adds nothing to Nodex.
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
  if (parsed.status === "rejected") {
    diagnose({ code: "invalid-mod", path: MOD_MANIFEST_PATH, message: parsed.message });
    return null;
  }
  for (const { kind, field, message } of parsed.issues)
    diagnose({
      code: kind === "unknown" ? "unknown-mod-part" : "invalid-mod",
      path: MOD_MANIFEST_PATH,
      field,
      message,
    });
  return parsed.manifest;
});
