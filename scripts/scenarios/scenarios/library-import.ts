import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioSeedPort,
} from "../contracts";

export const LIBRARY_IMPORT_SCENARIO_ID = "library-import" as const;
const REVISION = 1;
const FIXTURES = path.resolve("crates/nodex-import/tests/fixtures");
const execFileAsync = promisify(execFile);

interface LibraryImportSourcePaths {
  readonly obsidian: string;
  readonly notion: string;
  readonly evernote: string;
}

interface LibraryImportScenarioFacts extends ScenarioFacts {
  readonly sources: LibraryImportSourcePaths;
  readonly completedImportId: string;
}

const isSourcePaths = (value: unknown): value is LibraryImportSourcePaths =>
  typeof value === "object" &&
  value !== null &&
  ["obsidian", "notion", "evernote"].every((key) => {
    const pathname = (value as Record<string, unknown>)[key];
    return typeof pathname === "string" && path.isAbsolute(pathname);
  });

export const requireLibraryImportScenarioFacts = (value: unknown): LibraryImportScenarioFacts => {
  const facts = parseScenarioFacts(value) as Partial<LibraryImportScenarioFacts>;
  if (
    facts.scenarioId !== LIBRARY_IMPORT_SCENARIO_ID ||
    facts.scenarioRevision !== REVISION ||
    !isSourcePaths(facts.sources) ||
    typeof facts.completedImportId !== "string"
  ) {
    throw new Error("library-import facts are invalid");
  }
  return facts as LibraryImportScenarioFacts;
};

const materializeSources = async (workspace: string) => {
  const directory = path.join(workspace, "import-sources");
  const sources = {
    obsidian: path.join(directory, "Research Vault"),
    notion: path.join(directory, "Export-3f2a8c1e-Part-1.zip"),
    evernote: path.join(directory, "Personal.enex"),
  };
  await mkdir(directory, { recursive: true });
  const archiveOptions = { cwd: path.join(FIXTURES, "notion-html"), timeout: 30_000 };
  await Promise.all([
    cp(path.join(FIXTURES, "obsidian", "Research Vault"), sources.obsidian, { recursive: true }),
    copyFile(path.join(FIXTURES, "evernote", "Personal.enex"), sources.evernote),
    process.platform === "win32"
      ? execFileAsync("tar.exe", ["-a", "-cf", sources.notion, "."], archiveOptions)
      : execFileAsync("zip", ["-q", "-r", sources.notion, "."], archiveOptions),
  ]);
  return sources;
};

const materialize = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  if (!port.completeLibraryImport) {
    throw new Error("library-import requires Core seeding");
  }
  const sources = await materializeSources(workspace);
  const project = await port.createProject({ name: "Field journal", sources: [workspace] });
  if (!project.defaultDatabaseViewId) throw new Error("Field journal has no default Database View");

  const pageIdsByKey: Record<string, string> = {};
  let minimumCommitSeq = 0;
  for (const [key, title, markdown] of [
    [
      "fieldLog",
      "Field log",
      "Take spare sample vials and record water temperature before collecting each sample.",
    ],
    [
      "reading",
      "Reading queue",
      "Revisit the watershed guide before planning the spring transect.",
    ],
    ["packing", "Field kit", "- Sample jars\n- Field notebook\n- Spare batteries"],
  ] as const) {
    const pageId = createUuidV7();
    await port.createStandalonePage({
      pageId,
      documentId: createUuidV7(),
      operationId: createUuidV7(),
      projectId: project.id,
      title,
    });
    const receipt = await port.replaceOwnedDocument({
      pageId,
      projectId: project.id,
      operationId: createUuidV7(),
      mutationId: createUuidV7(),
      clientSessionId: `scenario:${LIBRARY_IMPORT_SCENARIO_ID}`,
      markdown,
    });
    minimumCommitSeq = Math.max(minimumCommitSeq, receipt.commitSeq);
    pageIdsByKey[key] = pageId;
  }

  const completed = await port.completeLibraryImport(sources.evernote, "evernote");
  pageIdsByKey.evernote = completed.rootPageId;

  return {
    version: 1,
    scenarioId: LIBRARY_IMPORT_SCENARIO_ID,
    scenarioRevision: REVISION,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey,
    entityIdsByKey: { completedImport: completed.importId },
    sourcePathsByKey: sources,
    minimumCommitSeq,
    materializedAt: new Date().toISOString(),
  };
};

const inspect = async (_port: ScenarioSeedPort, manifest: ScenarioManifest) => {
  const facts = requireLibraryImportScenarioFacts({
    scenarioId: manifest.scenarioId,
    scenarioRevision: manifest.scenarioRevision,
    sources: manifest.sourcePathsByKey,
    completedImportId: manifest.entityIdsByKey?.completedImport,
  });
  const [vault, notion, evernote] = await Promise.all([
    stat(facts.sources.obsidian),
    stat(facts.sources.notion),
    stat(facts.sources.evernote),
  ]);
  if (!vault.isDirectory() || !notion.isFile() || !evernote.isFile()) {
    throw new Error("library-import source paths do not match the scenario");
  }
  return facts;
};

export const libraryImportScenario: ScenarioDomainRecipe = {
  id: LIBRARY_IMPORT_SCENARIO_ID,
  revision: REVISION,
  materialize,
  inspect,
  parseFacts: requireLibraryImportScenarioFacts,
};
