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

export const MODS_EXAMPLES_SCENARIO_ID = "mods/examples" as const;
export const MODS_EXAMPLES_PROJECT = "Field Guide";
export const MODS_EXAMPLES_PAGE_KEY = "launch";
export const MODS_EXAMPLES_PAGE_TITLE = "Launch plan";

export const MODS_EXAMPLES_DEVELOPING_MOD = "focus";
/** Seeds run from the repository root, like the Tinyboard source fixture. */
const INSTALLED_MODS = {
  /** Shows views from a server and a file. */
  "page-tools": path.resolve("src/host/mods/fixtures/page-tools"),
  /** Hides keys and addresses from Agents. */
  "keep-out": path.resolve("packages/mod/examples/keep-out"),
  /** Translates messages for Agents. */
  "in-english": path.resolve("packages/mod/examples/in-english"),
  /** Watches chats, and runs a command without a server. */
  "done-today": path.resolve("packages/mod/examples/done-today"),
};
/** Shows a native view, also in Home. */
const DEVELOPING_SOURCE = path.resolve("packages/mod-ui/examples/focus");

/** The seeded copy of a Mod, whose source a person or a test can edit. */
export const seededModFolder = (workspace: string, name: string) =>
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
  const project = await port.createProject({ name: MODS_EXAMPLES_PROJECT, sources: [workspace] });
  if (!project.defaultDatabaseViewId) throw new Error("Mods scenario needs its saved Board");
  const pages = [
    { key: MODS_EXAMPLES_PAGE_KEY, title: MODS_EXAMPLES_PAGE_TITLE, markdown: LAUNCH_PLAN },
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
  const primary = await port.readPage(project.id, pageIdsByKey[MODS_EXAMPLES_PAGE_KEY]!);
  return {
    version: 1,
    scenarioId: MODS_EXAMPLES_SCENARIO_ID,
    scenarioRevision: 1,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey,
    minimumCommitSeq: primary.commitSeq,
    materializedAt: new Date().toISOString(),
  };
};

/**
 * Installs the example Mods from a reviewed copy of each folder, the way a person would, and loads
 * Focus from its folder while it is developed. The folders live in the seeded workspace, never in
 * the checkout, so "Update from folder" and edits work on their own copies.
 */
const materializeProfile = async ({
  nodexHome,
  workspace,
}: {
  readonly nodexHome: string;
  readonly workspace: string;
}) => {
  const copyMod = async (name: string, source: string) => {
    const folder = seededModFolder(workspace, name);
    await mkdir(path.dirname(folder), { recursive: true });
    await cp(source, folder, { recursive: true });
    return folder;
  };
  const installed = await Promise.all(
    Object.entries(INSTALLED_MODS).map(([name, source]) => copyMod(name, source)),
  );
  const developing = await copyMod(MODS_EXAMPLES_DEVELOPING_MOD, DEVELOPING_SOURCE);
  await cp(
    path.join(INSTALLED_MODS["page-tools"], "sample.outline"),
    path.join(workspace, "roadmap.outline"),
  );
  await runWithScenarioModRegistry(
    nodexHome,
    Effect.gen(function* () {
      const registry = yield* ModRegistry;
      for (const folder of installed) {
        const review = yield* registry.prepareFolder(folder);
        if (review.status !== "ready")
          return yield* Effect.die(
            new Error(`${path.basename(folder)} was rejected: ${review.reasons.join(" ")}`),
          );
        yield* registry.commit(review.preview.stagingId);
      }
      yield* registry.develop(developing);
    }),
  );
};

const inspect = async (
  port: ScenarioSeedPort,
  manifest: ScenarioManifest,
): Promise<ScenarioFacts> => {
  const pageId = manifest.pageIdsByKey[MODS_EXAMPLES_PAGE_KEY];
  if (!pageId) throw new Error("Mods scenario Page is missing");
  const page = await port.readPage(manifest.projectId, pageId);
  if (page.title !== MODS_EXAMPLES_PAGE_TITLE) throw new Error("Mods scenario Page is wrong");
  return { scenarioId: MODS_EXAMPLES_SCENARIO_ID, scenarioRevision: 1 };
};

/** A Project with Pages to outline, and a Mod for each way a Mod can change Nodex. */
export const modsExamplesScenario: ScenarioDomainRecipe = {
  id: MODS_EXAMPLES_SCENARIO_ID,
  revision: 1,
  materialize,
  materializeProfile,
  inspect,
  parseFacts: parseScenarioFacts,
};
