import { getIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import type {
  DatabaseApplyOperationV2,
  DatabaseContainerDescriptorV2,
  DatabaseModuleReadSnapshotV2,
  DatabasePageLayoutV2,
} from "../../../../shared/database-module-v2";
import {
  projectDatabaseDescriptor,
  projectDatabasePageLayout,
} from "@/lib/database-definition-projection";
import {
  commitDatabaseSettingsOperations,
  DatabaseSettingsMutationError,
  DatabaseSettingsReadError,
  readDatabaseSettingsAuthority,
  presentDatabaseSettings,
  readDatabasePageLayout,
  type DatabaseSettingsAuthority,
} from "@/lib/database-settings-runtime";
import { useUncoveredDefinitionOperations } from "@/lib/use-definition-writes";
import { useProjectionRegistration } from "@/lib/projection-invalidation-context";
import type { ProjectionRegistration } from "@/lib/projection-invalidation-registry";

export interface DatabaseSettingsMutation {
  /**
   * Builds the change from the settings on screen, which already include this
   * window's earlier changes. Runs again if someone else changed them first.
   */
  readonly buildOperations: (
    authority: DatabaseSettingsAuthority,
  ) => readonly DatabaseApplyOperationV2[];
  /** Reports a failure where the settings themselves are not on screen. */
  readonly onError?: (message: string) => void;
}

/** A Database's settings, with this window's own changes shown from the moment they are made. */
export interface DatabaseSettingsRuntime {
  readonly database: DatabaseContainerDescriptorV2 | null;
  readonly authority: DatabaseSettingsAuthority | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly pageLayout: DatabasePageLayoutV2 | null;
  readonly pageLayoutLoading: boolean;
  readonly loadPageLayout: (dataSourceId: string) => Promise<DatabasePageLayoutV2 | null>;
  readonly refresh: (minimumCommitSeq?: number) => Promise<DatabaseSettingsAuthority | null>;
  /** Resolves with settings that contain the change, or null when it did not go through. */
  readonly mutate: (input: DatabaseSettingsMutation) => Promise<DatabaseSettingsAuthority | null>;
}

const settingsErrorMessage = (error: unknown): string => {
  if (
    error instanceof DatabaseSettingsMutationError &&
    error.commandError.code === "revision_conflict"
  ) {
    return getIntl().formatMessage({
      id: "settings.database.settingsChangedElsewhereReviewTheLatest",
      defaultMessage: "Settings changed elsewhere. Review the latest values and try again.",
    });
  }
  if (error instanceof DatabaseSettingsMutationError) return error.commandError.message;
  if (error instanceof DatabaseSettingsReadError)
    return getIntl().formatMessage({
      id: "settings.database.couldntLoadDatabaseSettings",
      defaultMessage: "Couldn’t load database settings.",
    });
  return getIntl().formatMessage({
    id: "settings.database.couldntSaveDatabaseSettings",
    defaultMessage: "Couldn’t save database settings.",
  });
};

interface SettingsReadOwner {
  readonly projectId: string;
  readonly databaseId: string | null;
  readonly activeViewId: string;
  readonly refresh: DatabaseSettingsRuntime["refresh"];
}

interface SettingsRead {
  readonly minimumCommitSeq: number;
  result: Promise<DatabaseSettingsAuthority | null>;
}

export function useDatabaseSettingsRuntime(input: {
  readonly projectId: string;
  readonly databaseId: string | null;
  /** The Source the active View shows, when its rows already named it. */
  readonly dataSourceId?: string | null;
  readonly activeViewId: string;
}): DatabaseSettingsRuntime {
  const { projectId, activeViewId } = input;
  const [retainedDatabase, setRetainedDatabase] = useState<{
    readonly snapshot: DatabaseModuleReadSnapshotV2;
    readonly descriptor: DatabaseContainerDescriptorV2;
  } | null>(null);
  const descriptor =
    retainedDatabase?.snapshot.projectId === projectId ? retainedDatabase.descriptor : null;
  // While the View body resolves, the Database descriptor can prove that the
  // requested View is a sibling. Unknown targets must resolve their own Database.
  const canonicalDatabase =
    descriptor &&
    (input.databaseId
      ? descriptor.database.databaseId === input.databaseId
      : descriptor.views.some(
          (view) => view.viewId === activeViewId && view.lifecycle === "active",
        ))
      ? descriptor
      : null;
  const databaseId = input.databaseId ?? canonicalDatabase?.database.databaseId ?? null;
  const databaseOperations = useUncoveredDefinitionOperations(retainedDatabase?.snapshot ?? null);
  const database = useMemo(
    () => canonicalDatabase && projectDatabaseDescriptor(canonicalDatabase, databaseOperations),
    [canonicalDatabase, databaseOperations],
  );
  const [resolvedAuthority, setAuthority] = useState<DatabaseSettingsAuthority | null>(null);
  const canonicalAuthority =
    resolvedAuthority?.snapshot.projectId === projectId &&
    resolvedAuthority.database.database.databaseId === databaseId &&
    resolvedAuthority.view.viewId === activeViewId
      ? resolvedAuthority
      : null;
  const authorityOperations = useUncoveredDefinitionOperations(
    canonicalAuthority?.snapshot ?? null,
  );
  const authority = useMemo(
    () => canonicalAuthority && presentDatabaseSettings(canonicalAuthority, authorityOperations),
    [authorityOperations, canonicalAuthority],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [canonicalPageLayout, setPageLayout] = useState<Awaited<
    ReturnType<typeof readDatabasePageLayout>
  > | null>(null);
  const layoutOperations = useUncoveredDefinitionOperations(canonicalPageLayout?.snapshot ?? null);
  const pageLayout = useMemo(
    () =>
      canonicalPageLayout &&
      projectDatabasePageLayout(canonicalPageLayout.layout, layoutOperations),
    [canonicalPageLayout, layoutOperations],
  );
  const [pageLayoutLoading, setPageLayoutLoading] = useState(false);
  const authorityRef = useRef(canonicalAuthority);
  const pageLayoutSourceRef = useRef<string | null>(null);
  const expectedSourceRef = useRef(input.dataSourceId ?? null);
  const readInFlight = useRef<SettingsRead | null>(null);
  const layoutSequence = useRef(0);
  const readOwner = useRef<SettingsReadOwner | null>(null);

  const loadPageLayout = useCallback(
    async (dataSourceId: string): Promise<DatabasePageLayoutV2 | null> => {
      const owner = readOwner.current;
      if (!owner) return null;
      const sequence = ++layoutSequence.current;
      const isCurrent = () => readOwner.current === owner && sequence === layoutSequence.current;
      pageLayoutSourceRef.current = dataSourceId;
      setPageLayoutLoading(true);
      return runWithCleanup<DatabasePageLayoutV2 | null>(
        async () => {
          const next = await readDatabasePageLayout({
            projectId,
            dataSourceId,
            minimumCommitSeq: authorityRef.current?.snapshot.commitSeq,
          });
          if (!isCurrent()) return null;
          setPageLayout(next);
          return next.layout;
        },
        {
          onError: (nextError) => {
            if (!isCurrent()) return null;
            console.error("[database-settings:page-layout]", nextError);
            setError(settingsErrorMessage(nextError));
            return null;
          },
          cleanup: () => {
            if (isCurrent()) setPageLayoutLoading(false);
          },
        },
      );
    },
    [projectId],
  );

  /**
   * Reads the settings again. A caller that only needs a certain commit shares
   * what is already on screen or on its way; a read overtaken by a newer one
   * resolves with that one.
   */
  const refresh = useCallback(
    async (minimumCommitSeq?: number): Promise<DatabaseSettingsAuthority | null> => {
      const owner = readOwner.current;
      if (
        !databaseId ||
        owner?.projectId !== projectId ||
        owner.databaseId !== databaseId ||
        owner.activeViewId !== activeViewId
      )
        return null;
      if (minimumCommitSeq !== undefined) {
        const current = authorityRef.current;
        if (current && current.snapshot.commitSeq >= minimumCommitSeq) return current;
        const active = readInFlight.current;
        if (active && active.minimumCommitSeq >= minimumCommitSeq) return active.result;
      }
      setLoading(authorityRef.current === null);
      const inFlight: SettingsRead = {
        minimumCommitSeq: minimumCommitSeq ?? 0,
        result: Promise.resolve(null),
      };
      readInFlight.current = inFlight;
      const isCurrent = () => readOwner.current === owner && readInFlight.current === inFlight;
      const overtaken = () =>
        readOwner.current === owner ? (readInFlight.current?.result ?? authorityRef.current) : null;
      inFlight.result = runWithCleanup<DatabaseSettingsAuthority | null>(
        async () => {
          const next = await readDatabaseSettingsAuthority({
            projectId,
            databaseId,
            dataSourceId:
              authorityRef.current?.dataSource.dataSourceId ?? expectedSourceRef.current,
            preferredViewId: activeViewId,
            ...(minimumCommitSeq === undefined ? {} : { minimumCommitSeq }),
            onReadDatabase: (nextDescriptor, snapshot) => {
              if (isCurrent()) setRetainedDatabase({ descriptor: nextDescriptor, snapshot });
            },
          });
          if (!isCurrent()) return overtaken();
          readInFlight.current = null;
          authorityRef.current = next;
          setAuthority(next);
          setError(null);
          setLoading(false);
          if (pageLayoutSourceRef.current === next.dataSource.dataSourceId)
            void loadPageLayout(next.dataSource.dataSourceId);
          return next;
        },
        {
          onError: (nextError) => {
            if (!isCurrent()) return Promise.resolve(overtaken());
            readInFlight.current = null;
            console.error("[database-settings:read]", nextError);
            setError(settingsErrorMessage(nextError));
            setLoading(false);
            return null;
          },
        },
      );
      return inFlight.result;
    },
    [activeViewId, databaseId, loadPageLayout, projectId],
  );

  const refreshIdentity = JSON.stringify([projectId, databaseId, activeViewId]);
  const [previousIdentity, setPreviousIdentity] = useState(refreshIdentity);
  if (previousIdentity !== refreshIdentity) {
    setPreviousIdentity(refreshIdentity);
    setPageLayout(null);
    setPageLayoutLoading(false);
  }
  useLayoutEffect(() => {
    expectedSourceRef.current = input.dataSourceId ?? null;
  }, [input.dataSourceId]);
  useLayoutEffect(() => {
    authorityRef.current = null;
    pageLayoutSourceRef.current = null;
    readInFlight.current = null;
    readOwner.current = { projectId, databaseId, activeViewId, refresh };
    void refresh();
    return () => {
      readOwner.current = null;
    };
  }, [activeViewId, databaseId, projectId, refresh]);

  const projectionRegistration: ProjectionRegistration | null =
    canonicalDatabase && retainedDatabase
      ? {
          scope: {
            kind: "project" as const,
            libraryId: canonicalDatabase.database.libraryId,
            projectId,
          },
          consumerKey: `database-settings:${projectId}:${databaseId}`,
          getDependencies: () => ({
            aggregate: false as const,
            databaseIds: [canonicalDatabase.database.databaseId],
            dataSourceIds: canonicalDatabase.views
              .filter((view) => view.viewId === activeViewId)
              .map((view) => view.dataSourceId),
            viewIds: canonicalDatabase.views.map((view) => view.viewId),
          }),
          getCursor: () => {
            const { storeEpoch, commitSeq } = (canonicalAuthority ?? retainedDatabase).snapshot;
            return { storeEpoch, commitSeq };
          },
          invalidate: async (cause) => {
            await refresh(cause.kind === "effect" ? cause.stream.commitSeq : undefined);
          },
        }
      : null;
  useProjectionRegistration(projectionRegistration);

  const mutate = async ({
    buildOperations,
    onError,
  }: DatabaseSettingsMutation): Promise<DatabaseSettingsAuthority | null> => {
    /** Reads through whichever View is open by now; leaving the Database ends the wait. */
    const read = async (minimumCommitSeq?: number): Promise<DatabaseSettingsAuthority> => {
      const owner = readOwner.current;
      const next =
        owner?.projectId === projectId && owner.databaseId === databaseId
          ? await owner.refresh(minimumCommitSeq)
          : null;
      if (next) return next;
      throw new DatabaseSettingsReadError("Database settings are no longer open", false);
    };
    setError(null);
    return runWithCleanup<DatabaseSettingsAuthority | null>(
      async () =>
        commitDatabaseSettingsOperations({
          projectId,
          authority: authorityRef.current ?? (await read(0)),
          buildOperations,
          refresh: read,
        }),
      {
        onError: async (nextError) => {
          const owner = readOwner.current;
          const open = owner?.projectId === projectId && owner.databaseId === databaseId;
          // Only the change itself matters to someone who has left the Database.
          if (!open && nextError instanceof DatabaseSettingsReadError) return null;
          console.error("[database-settings:mutation]", nextError);
          const message = settingsErrorMessage(nextError);
          if (open && !(nextError instanceof DatabaseSettingsReadError)) await owner.refresh();
          if (onError) onError(message);
          else if (open) setError(message);
          return null;
        },
      },
    );
  };

  return {
    database,
    authority,
    loading,
    error,
    pageLayout,
    pageLayoutLoading,
    loadPageLayout,
    refresh,
    mutate,
  };
}
