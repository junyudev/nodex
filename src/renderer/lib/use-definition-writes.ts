import { useMemo, useSyncExternalStore } from "react";
import { localDatabaseEdits, uncoveredDefinitionOperations } from "./local-database-edits";

/** This window's Database definition changes, oldest first. */
export const useDefinitionWrites = () =>
  useSyncExternalStore(
    localDatabaseEdits.subscribeDefinitionWrites,
    localDatabaseEdits.getDefinitionWrites,
  );

/** This window's definition changes that data read at `cursor` does not contain yet. */
export const useUncoveredDefinitionOperations = (
  cursor: { readonly storeEpoch: string; readonly commitSeq: number } | null,
) => {
  const writes = useDefinitionWrites();
  const storeEpoch = cursor?.storeEpoch;
  const commitSeq = cursor?.commitSeq ?? 0;
  return useMemo(
    () =>
      uncoveredDefinitionOperations(
        writes,
        storeEpoch === undefined ? null : { storeEpoch, commitSeq },
      ),
    [commitSeq, storeEpoch, writes],
  );
};
