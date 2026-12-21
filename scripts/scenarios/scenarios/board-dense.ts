import { createUuidV7 } from "../../../src/shared/uuid-v7";
import type { WorkflowStatus } from "../../../src/shared/workflow-status";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioPageSeed,
  type ScenarioSeedPort,
} from "../contracts";
import { createProjectBoardAndListViews } from "../seed/project-views";

export const BOARD_DENSE_SCENARIO_ID = "board/dense" as const;
export const BOARD_DENSE_SCENARIO_REVISION = 4 as const;
export const BOARD_DENSE_PRIMARY_PAGE_KEY = "primaryDoingPage" as const;

export interface BoardDenseScenarioFacts extends ScenarioFacts {
  readonly totalRows: number;
  readonly groups: Readonly<Record<WorkflowStatus, number>>;
  readonly listViewId: string;
  readonly primaryDoingPage: {
    readonly pageId: string;
    readonly title: string;
    readonly descriptionPreview: string;
    readonly documentReadiness: "pending_genesis" | "ready" | "failed";
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const requireBoardDenseScenarioFacts = (value: unknown): BoardDenseScenarioFacts => {
  const envelope = parseScenarioFacts(value);
  const candidate = value as Record<string, unknown>;
  const primary = candidate.primaryDoingPage;
  const groups = candidate.groups;
  if (
    typeof candidate.totalRows !== "number" ||
    candidate.totalRows < 0 ||
    !isRecord(groups) ||
    !["triage", "plan", "doing", "review", "done", "canceled"].every(
      (status) => typeof groups[status] === "number" && groups[status] >= 0,
    ) ||
    typeof candidate.listViewId !== "string" ||
    !isRecord(primary) ||
    typeof primary.pageId !== "string" ||
    typeof primary.title !== "string" ||
    typeof primary.descriptionPreview !== "string" ||
    !["pending_genesis", "ready", "failed"].includes(String(primary.documentReadiness))
  ) {
    throw new Error("board/dense facts are invalid");
  }
  if (
    envelope.scenarioId !== BOARD_DENSE_SCENARIO_ID ||
    envelope.scenarioRevision !== BOARD_DENSE_SCENARIO_REVISION
  ) {
    throw new Error("board/dense facts identity is invalid");
  }
  return value as BoardDenseScenarioFacts;
};

interface BoardDensePageDefinition {
  readonly key: string;
  readonly status: WorkflowStatus;
  readonly title: string;
  readonly markdown: string;
  readonly replaceAfterCreate?: string;
}

const retryIdempotentOperation = async <Value>(operation: () => Promise<Value>): Promise<Value> => {
  try {
    return await operation();
  } catch {
    return await operation();
  }
};

export const BOARD_DENSE_PAGES: readonly BoardDensePageDefinition[] = [
  {
    key: "offlineRecovery",
    status: "triage",
    title: "Clarify offline recovery copy",
    markdown: "Explain how recovery behaves while the network is unavailable.",
  },
  {
    key: "wrappingTitle",
    status: "triage",
    title: "A deliberately long Page title that wraps without hiding the card actions",
    markdown: "Keep the actions reachable at every supported card width.",
  },
  { key: "emptyBrief", status: "triage", title: "Empty brief", markdown: "" },
  {
    key: "sceneOwnership",
    status: "plan",
    title: "Map Project Scene ownership",
    markdown:
      "# Scene ownership\n\n- Window session owns tabs\n- Core owns durable Pages\n\nKeep the boundary explicit.",
  },
  {
    key: "keyboardPaths",
    status: "plan",
    title: "Review keyboard paths",
    markdown: "Review navigation, focus, and escape behavior.",
  },
  {
    key: BOARD_DENSE_PRIMARY_PAGE_KEY,
    status: "doing",
    title: "Unify Database View rendering",
    markdown: "",
    replaceAfterCreate:
      "# Rendering contract\n\n- Use the authoritative Database projection\n- Preserve canonical Page identity\n\nKeep Board and Page views convergent.",
  },
  {
    key: "boundedProjection",
    status: "doing",
    title: "Keep projection updates bounded",
    markdown:
      "A deliberately longer preview explains that local commits should update only the affected projection window while preserving causal coverage.",
  },
  {
    key: "localFirstIdentity",
    status: "doing",
    title: "Preserve local-first identity",
    markdown: "Canonical identifiers remain stable across every projection.",
  },
  {
    key: "electronGeometry",
    status: "review",
    title: "Verify real Electron geometry",
    markdown: "Exercise the actual desktop boundary at the canonical viewport.",
  },
  {
    key: "isolatedWorkflow",
    status: "done",
    title: "Ship the isolated UI workflow",
    markdown: "The same recipe now serves Core, Electron, and seeded development homes.",
  },
] as const;

const materializeBoardDense = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  const project = await port.createProject({
    name: "Dense Board",
    sources: [workspace],
  });
  const seeds: readonly ScenarioPageSeed[] = BOARD_DENSE_PAGES.map((page) => ({
    ...page,
    pageId: createUuidV7(),
    operationId: createUuidV7(),
    projectId: project.id,
  }));
  const pageIdsByKey: Record<string, string> = {};
  for (const seed of seeds) {
    await retryIdempotentOperation(() => port.createPage(seed));
    pageIdsByKey[seed.key] = seed.pageId;
  }
  const primaryDefinition = BOARD_DENSE_PAGES.find(
    (page) => page.key === BOARD_DENSE_PRIMARY_PAGE_KEY,
  );
  const primary = seeds.find((page) => page.key === BOARD_DENSE_PRIMARY_PAGE_KEY);
  if (!primary || !primaryDefinition?.replaceAfterCreate) {
    throw new Error("board/dense primary Page definition is missing");
  }
  const referenceTargetPageId = pageIdsByKey.boundedProjection;
  if (!referenceTargetPageId) {
    throw new Error("board/dense reference target Page is missing");
  }
  const replacementIntent = {
    mutationId: createUuidV7(),
    operationId: createUuidV7(),
    clientSessionId: `scenario:${BOARD_DENSE_SCENARIO_ID}`,
    projectId: project.id,
    pageId: primary.pageId,
    markdown: [
      primaryDefinition.replaceAfterCreate,
      "",
      `Related Page: <nodex://pages/${referenceTargetPageId}>`,
      "",
      `[Open projection notes](nodex://pages/${referenceTargetPageId})`,
      "",
      `::page-ref{page="${referenceTargetPageId}"}`,
    ].join("\n"),
  } as const;
  const replacement = await retryIdempotentOperation(() =>
    port.replaceOwnedDocument(replacementIntent),
  );
  if (!project.defaultDatabaseViewId) {
    throw new Error("board/dense Project has no default Database View");
  }
  const views = await createProjectBoardAndListViews(port, project.id);
  return {
    version: 1,
    scenarioId: BOARD_DENSE_SCENARIO_ID,
    scenarioRevision: BOARD_DENSE_SCENARIO_REVISION,
    projectId: project.id,
    databaseViewId: project.defaultDatabaseViewId,
    pageIdsByKey,
    entityIdsByKey: { listView: views.listViewId },
    minimumCommitSeq: Math.max(replacement.commitSeq, views.commitSeq),
    materializedAt: new Date().toISOString(),
  };
};

const inspectBoardDense = async (
  port: ScenarioSeedPort,
  manifest: ScenarioManifest,
): Promise<BoardDenseScenarioFacts> => {
  const primaryPageId = manifest.pageIdsByKey[BOARD_DENSE_PRIMARY_PAGE_KEY];
  if (!primaryPageId) throw new Error("board/dense manifest has no primary Page");
  const listViewId = manifest.entityIdsByKey?.listView;
  if (!listViewId) throw new Error("board/dense manifest has no List View");
  const board = await port.readBoard(
    manifest.projectId,
    manifest.databaseViewId,
    manifest.minimumCommitSeq,
  );
  const primary = await port.readPage(manifest.projectId, primaryPageId, manifest.minimumCommitSeq);
  const facts: BoardDenseScenarioFacts = {
    scenarioId: manifest.scenarioId,
    scenarioRevision: manifest.scenarioRevision,
    totalRows: board.totalRows,
    groups: board.groups,
    listViewId,
    primaryDoingPage: {
      pageId: primary.pageId,
      title: primary.title,
      descriptionPreview: primary.descriptionPreview,
      documentReadiness: primary.documentReadiness,
    },
  };
  if (
    facts.totalRows !== BOARD_DENSE_PAGES.length ||
    facts.groups.triage !== 3 ||
    facts.groups.plan !== 2 ||
    facts.groups.doing !== 3 ||
    facts.groups.review !== 1 ||
    facts.groups.done !== 1 ||
    facts.listViewId !== listViewId ||
    facts.primaryDoingPage.title !== "Unify Database View rendering" ||
    facts.primaryDoingPage.documentReadiness !== "ready"
  ) {
    throw new Error(
      `board/dense materialized facts do not match revision ${BOARD_DENSE_SCENARIO_REVISION}`,
    );
  }
  return facts;
};

export const boardDenseScenario: ScenarioDomainRecipe = {
  id: BOARD_DENSE_SCENARIO_ID,
  revision: BOARD_DENSE_SCENARIO_REVISION,
  materialize: materializeBoardDense,
  inspect: inspectBoardDense,
  parseFacts: requireBoardDenseScenarioFacts,
};
