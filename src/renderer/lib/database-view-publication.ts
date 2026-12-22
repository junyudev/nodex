import type {
  DatabaseViewLayout,
  DatabaseViewPresentationConfig,
  DatabaseViewRules,
} from "../../shared/database-kernel";
import type { DatabaseViewPersonalPreferencesV2 } from "../../shared/database-module-v2";
import { createUuidV7 } from "../../shared/uuid-v7";
import { putDatabaseViewOperation } from "./database-settings-operations";
import type { DatabaseViewRenderModel } from "./database-view-render-model";
import {
  commitDatabaseViewOperations,
  type DatabaseViewMutationReceipt,
} from "./database-view-row-mutations";
import { localDatabaseEdits, type LocalDatabaseEditSubmission } from "./local-database-edits";

interface PublishedDefinition {
  readonly layout?: DatabaseViewLayout;
  readonly rules?: DatabaseViewRules;
  readonly presentation?: DatabaseViewPresentationConfig;
}

/**
 * Saves how a View looks for everyone. Every open surface shows the new
 * definition at once, and goes back to the old one if it does not go through.
 */
export const publishDatabaseView = async (
  model: DatabaseViewRenderModel,
  definition: PublishedDefinition,
  prepare?: LocalDatabaseEditSubmission<unknown>["prepare"],
): Promise<DatabaseViewMutationReceipt> => {
  const { view } = model.query;
  const { layout, ...config } = definition;
  const operationId = createUuidV7();
  try {
    const receipt = await commitDatabaseViewOperations({
      model,
      operationId,
      prepare,
      operations: [
        putDatabaseViewOperation(view, {
          ...(layout ? { layout } : {}),
          config: { ...view.config, ...config },
        }),
      ],
    });
    if (!receipt) throw new Error("The Database View publication returned no receipt");
    return receipt;
  } catch (error) {
    localDatabaseEdits.forsake(operationId);
    throw error;
  }
};

/**
 * Publishes settings the person had for themselves, together with the personal
 * settings that remain. It takes its turn when it is made, and `remaining` is
 * asked in that turn, once the person's own settings are saved. What the person
 * changes meanwhile then follows the publication instead of being overwritten.
 */
export const publishPersonalDatabaseView = async (
  model: DatabaseViewRenderModel,
  definition: PublishedDefinition,
  remaining: () => Promise<DatabaseViewPersonalPreferencesV2>,
): Promise<DatabaseViewPersonalPreferencesV2 & { readonly commitSeq: number }> => {
  const kept: { preferences?: DatabaseViewPersonalPreferencesV2 } = {};
  const { committedRevisions, commitSeq } = await publishDatabaseView(
    model,
    definition,
    async (operations) => {
      kept.preferences = await remaining();
      const { revision, rulesOverride, presentationOverride } = kept.preferences;
      return [
        ...operations,
        {
          kind: "put_view_personal_preferences",
          viewId: model.databaseViewId,
          expectedRevision: revision,
          rulesOverride,
          presentationOverride,
        },
      ];
    },
  );
  const { preferences } = kept;
  if (!preferences) throw new Error("The View was published without personal settings");
  const revision = Object.entries(committedRevisions).find(
    ([key]) => key.startsWith("view_preferences:") && key.endsWith(`:${model.databaseViewId}`),
  )?.[1];
  return { ...preferences, revision: revision ?? preferences.revision, commitSeq };
};
