import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import { ModRegistry } from "../../../src/host/mods/ModRegistry";
import { runWithScenarioModRegistry } from "../adapters/core-client-seed-runtime";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioSeedPort,
} from "../contracts";

export const MODS_PAGE_TOOLS_SCENARIO_ID = "mods/page-tools" as const;
export const MODS_PAGE_TOOLS_PROJECT = "Field Guide";
export const MODS_PAGE_TOOLS_PAGE_KEY = "launch";
export const MODS_PAGE_TOOLS_PAGE_TITLE = "Launch plan";

const INSTALLED_MOD = "page-tools";
export const MODS_PAGE_TOOLS_DEVELOPING_MOD = "focus";
/** Seeds run from the repository root, like the Tinyboard source fixture. */
const SOURCES = {
  /** Shows views from a server and a file. */
  [INSTALLED_MOD]: path.resolve("src/host/mods/fixtures/page-tools"),
  /** Shows a native view, also in Home. */
  [MODS_PAGE_TOOLS_DEVELOPING_MOD]: path.resolve("packages/mod-ui/examples/focus"),
};

/** The seeded copy of a Mod, whose source a person or a test can edit. */
export const modsPageToolsFolder = (workspace: string, name: string) =>
  path.join(workspace, "mods", name);

const LAUNCH_PLAN = `Ship the field guide to the first three teams, then open it to everyone.

## Goals

Every team can find the guide from the rail and keep its own notes beside each Page.

## Timeline

### Week 1

Invite the pilot teams and collect their first questions.

### Week 2

Fold the answers back into the guide and publish the changes.

## Risks

Teams may keep their old notes. Pair each pilot with someone who has used the guide.

## Owners

Design owns the outline, engineering owns the release, and support owns the questions.
`;

const RESEARCH = `## Interviews

Five teams described how they find guidance today.

## Patterns

Most teams search first and browse second.
`;

const materialize = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  const project = await port.createProject({ name: MODS_PAGE_TOOLS_PROJECT, sources: [workspace] });
  if (!project.defaultDatabaseViewId) throw new Error("Mods scenario needs its saved Board");
  const pages = [
    { key: MODS_PAGE_TOOLS_PAGE_KEY, title: MODS_PAGE_TOOLS_PAGE_TITLE, markdown: LAUNCH_PLAN },
    { key: "research", title: "Research notes", markdown: RESEARCH },
  ];
  const pageIdsByKey: Record<string, string> = {};
  for (const page of pages) {
    const pageId = createUuidV7();
    await port.createPage({
      key: page.key,
      pageId,
      operationId: createUuidV7(),
      projectId: project.id,
      status: "doing",
      title: page.title,
      markdown: page.markdown,
    });
    pageIdsByKey[page.key] = pageId;
  }
  const primary = await port.readPage(project.id, pageIdsByKey[MODS_PAGE_TOOLS_PAGE_KEY]!);
  return {
    version: 1,
    scenarioId: MODS_PAGE_TOOLS_SCENARIO_ID,
    scenarioRevision: 1,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey,
    minimumCommitSeq: primary.commitSeq,
    materializedAt: new Date().toISOString(),
  };
};

/**
 * Installs Page Tools from a reviewed copy of its folder, the way a person would, and loads Focus
 * from its folder while it is developed. The folders live in the seeded workspace, never in the
 * checkout, so "Update from folder" and edits work on their own copies.
 */
const materializeProfile = async ({
  nodexHome,
  workspace,
}: {
  readonly nodexHome: string;
  readonly workspace: string;
}) => {
  const copyMod = async (name: keyof typeof SOURCES) => {
    const folder = modsPageToolsFolder(workspace, name);
    await mkdir(path.dirname(folder), { recursive: true });
    await cp(SOURCES[name], folder, { recursive: true });
    return folder;
  };
  const installed = await copyMod(INSTALLED_MOD);
  const developing = await copyMod(MODS_PAGE_TOOLS_DEVELOPING_MOD);
  await cp(
    path.join(SOURCES[INSTALLED_MOD], "sample.outline"),
    path.join(workspace, "roadmap.outline"),
  );
  await runWithScenarioModRegistry(
    nodexHome,
    Effect.gen(function* () {
      const registry = yield* ModRegistry;
      const review = yield* registry.prepareFolder(installed);
      if (review.status !== "ready")
        return yield* Effect.die(
          new Error(`${INSTALLED_MOD} was rejected: ${review.reasons.join(" ")}`),
        );
      yield* registry.commit(review.preview.stagingId);
      yield* registry.develop(developing);
    }),
  );
};

const inspect = async (
  port: ScenarioSeedPort,
  manifest: ScenarioManifest,
): Promise<ScenarioFacts> => {
  const pageId = manifest.pageIdsByKey[MODS_PAGE_TOOLS_PAGE_KEY];
  if (!pageId) throw new Error("Mods scenario Page is missing");
  const page = await port.readPage(manifest.projectId, pageId);
  if (page.title !== MODS_PAGE_TOOLS_PAGE_TITLE) throw new Error("Mods scenario Page is wrong");
  return { scenarioId: MODS_PAGE_TOOLS_SCENARIO_ID, scenarioRevision: 1 };
};

/** A Project with Pages to outline, and the Page Tools and Focus Mods installed from folders. */
export const modsPageToolsScenario: ScenarioDomainRecipe = {
  id: MODS_PAGE_TOOLS_SCENARIO_ID,
  revision: 1,
  materialize,
  materializeProfile,
  inspect,
  parseFacts: parseScenarioFacts,
};
