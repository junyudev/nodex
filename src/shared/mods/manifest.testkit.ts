import { parseModManifest, type ModManifest } from "./manifest";

/** A manifest Nodex reads whole. A fixture with a mistake fails instead of losing that part. */
export function modManifestFixture(value: unknown): ModManifest {
  const parsed = parseModManifest(value);
  if (parsed.status === "rejected") throw new Error(parsed.message);
  if (parsed.issues.length > 0) throw new Error(JSON.stringify(parsed.issues));
  const { systemPrompts, ...manifest } = parsed.manifest;
  if (systemPrompts.length > 0) throw new Error("Their words come from files of a package.");
  return { ...manifest, systemPrompts: [] };
}
