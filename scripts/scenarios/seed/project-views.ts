import { createUuidV7 } from "../../../src/shared/uuid-v7";
import { parseDatabaseViewId } from "../../../src/shared/database-identities";
import type { DatabaseViewRecordV2 } from "../../../src/shared/database-module-v2";
import type { ScenarioSeedPort } from "../contracts";

/** The public Database boundary these helpers need, which Electron specs reach over IPC too. */
export type ProjectDatabasePort = Pick<ScenarioSeedPort, "readDatabase" | "applyDatabase">;

type DatabaseOperations = Parameters<ScenarioSeedPort["applyDatabase"]>[0]["operations"];

const projectDatabase = async (port: ProjectDatabasePort, projectId: string) => {
  const read = await port.readDatabase({
    projectId,
    read: { target: { kind: "project_default" }, mode: "database" },
  });
  if (!read.ok) throw new Error(read.error.message);
  if (read.value.value.kind !== "database") {
    throw new Error("The Project's default Database descriptor is unavailable");
  }
  const view = read.value.value.value.views.find((candidate) => candidate.isDefault);
  if (!view) throw new Error("The Project's default View is unavailable");
  const apply = async (operations: DatabaseOperations) => {
    const result = await port.applyDatabase({
      operationId: createUuidV7(),
      projectId,
      storeEpoch: read.value.storeEpoch,
      actor: { kind: "scenario_seed" },
      operations,
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };
  const readView = async (viewId: DatabaseViewRecordV2["viewId"]) => {
    const result = await port.readDatabase({
      projectId,
      read: { target: { kind: "view", viewId }, mode: "view" },
    });
    if (!result.ok) throw new Error(result.error.message);
    if (result.value.value.kind !== "view") {
      throw new Error("The Project's View descriptor is unavailable");
    }
    return result.value.value.value;
  };
  return { view, apply, readView, commitSeq: read.value.commitSeq };
};

/**
 * A Project's Database opens as a List. Scenarios that drive Board cards and columns switch
 * its default View to a Board named Board, as a person does from Layout, in the Board's
 * default presentation: Page previews on cards and the Page ID left to the List.
 */
export const showProjectAsBoard = async (
  port: ProjectDatabasePort,
  projectId: string,
): Promise<{ readonly viewId: string; readonly commitSeq: number }> => {
  const { view, apply, readView, commitSeq } = await projectDatabase(port, projectId);
  if (view.layout !== "board") {
    await apply([
      {
        kind: "change_view_layout",
        databaseId: view.databaseId,
        viewId: view.viewId,
        expectedRevision: view.revision,
        layout: "board",
      },
    ]);
  }
  const board = await readView(view.viewId);
  const { display } = board.config.presentation;
  const fields = display.fields.filter(
    (field) => field.kind !== "intrinsic" || field.field !== "page_key",
  );
  if (board.name === "Board" && fields.length === display.fields.length) {
    return { viewId: board.viewId, commitSeq };
  }
  const renamed = await apply([
    {
      kind: "put_view",
      databaseId: board.databaseId,
      dataSourceId: board.dataSourceId,
      viewId: board.viewId,
      expectedRevision: board.revision,
      name: "Board",
      layout: "board",
      config: {
        ...board.config,
        presentation: {
          ...board.config.presentation,
          display: { ...display, fields },
        },
      },
      isDefault: true,
    },
  ]);
  return { viewId: board.viewId, commitSeq: renamed.commitSeq };
};

/**
 * Scenarios that compare layouts get both: the default Board and an ordinary List View with
 * the same rules beside it.
 */
export const createProjectBoardAndListViews = async (
  port: ProjectDatabasePort,
  projectId: string,
): Promise<{
  readonly boardViewId: string;
  readonly listViewId: string;
  readonly commitSeq: number;
}> => {
  const board = await showProjectAsBoard(port, projectId);
  const { view, apply, readView } = await projectDatabase(port, projectId);
  const listViewId = parseDatabaseViewId(createUuidV7());
  await apply([
    {
      kind: "duplicate_view",
      databaseId: view.databaseId,
      sourceViewId: view.viewId,
      expectedRevision: view.revision,
      newViewId: listViewId,
    },
    {
      kind: "change_view_layout",
      databaseId: view.databaseId,
      viewId: listViewId,
      expectedRevision: 1,
      layout: "list",
    },
  ]);
  const list = await readView(listViewId);
  const renamed = await apply([
    {
      kind: "put_view",
      databaseId: list.databaseId,
      dataSourceId: list.dataSourceId,
      viewId: list.viewId,
      expectedRevision: list.revision,
      name: "List",
      layout: "list",
      config: list.config,
      isDefault: false,
    },
  ]);
  return {
    boardViewId: board.viewId,
    listViewId,
    commitSeq: Math.max(board.commitSeq, renamed.commitSeq),
  };
};
