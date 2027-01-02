import * as Effect from "effect/Effect";
import { packageRelativePath } from "../../shared/agent-plugins/validation";
import {
  MOD_MANIFEST_PATH,
  parseModManifest,
  type DeclaredModSystemPrompt,
  type ModManifest,
  type ModSystemPrompt,
} from "../../shared/mods/manifest";
import { SYSTEM_PROMPT_TEXT_MAX_LENGTH } from "../../shared/system-prompt-limits";
import type { PackageFiles } from "./PackageFiles";
import { readComponentJson, readDocument, type Diagnose } from "./package-documents";

/** Reads a system prompt's words. One whose file cannot be used is reported there and left out. */
const readSystemPrompt = Effect.fnUntraced(function* (
  files: PackageFiles,
  { file, ...prompt }: DeclaredModSystemPrompt,
  diagnose: Diagnose,
) {
  if (file === undefined) return [{ ...prompt, text: null }] satisfies ModSystemPrompt[];
  const path = packageRelativePath(file) ?? file;
  const document = yield* readDocument(files, path);
  const text = document.status === "read" ? document.value.trim() : "";
  const problem =
    document.status === "missing"
      ? "The file is missing."
      : document.status === "invalid"
        ? document.message
        : text === ""
          ? "The file is empty."
          : text.length > SYSTEM_PROMPT_TEXT_MAX_LENGTH
            ? `The file has ${text.length} characters. A system prompt can have ${SYSTEM_PROMPT_TEXT_MAX_LENGTH}.`
            : null;
  if (problem === null) return [{ ...prompt, text }] satisfies ModSystemPrompt[];
  diagnose({
    code: document.status === "invalid" && document.unsafe ? "unsafe-path" : "invalid-mod",
    path,
    message: `System prompt "${prompt.id}" was left out. ${problem}`,
  });
  return [];
});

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
  const systemPrompts = yield* Effect.forEach(parsed.manifest.systemPrompts, (prompt) =>
    readSystemPrompt(files, prompt, diagnose),
  );
  return { ...parsed.manifest, systemPrompts: systemPrompts.flat() } satisfies ModManifest;
});
