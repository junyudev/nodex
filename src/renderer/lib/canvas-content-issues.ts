import { getIntl } from "@/lib/i18n";
import { exportRecoveryEnvelope } from "./document-recovery-export";
import {
  contentRoutingIdentityKey,
  type ContentRoutingIdentity,
} from "../../shared/content-routing-context";
import type { CanvasSceneProvider } from "./canvas-scene-provider";
import {
  contentEditIssues,
  contentRecoveryIssueId,
  type ContentEditIssue,
} from "./content-edit-issues";

export async function exportCanvasRecovery(
  provider: Pick<CanvasSceneProvider, "exportRecovery">,
  scope: ContentRoutingIdentity & { readonly documentId: string },
): Promise<void> {
  const data = await provider.exportRecovery();
  await exportRecoveryEnvelope(scope, scope.documentId, data);
}

/** Observe the shared Canvas provider, so repeated surfaces do not create duplicate problems. */
export function observeCanvasContentIssues(
  provider: CanvasSceneProvider,
  scope: ContentRoutingIdentity & {
    readonly documentId: string;
    readonly ownerBlockId: string;
    readonly storeEpoch: string;
    readonly generation: number;
  },
): () => void {
  let pendingSince: number | null = null;
  let failedMutationId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let issues: readonly ContentEditIssue[] = [];
  let signature = "";
  const listeners = new Set<() => void>();
  const update = () => {
    clearTimeout(timer);
    timer = undefined;
    const status = provider.getStatus();
    const now = Date.now();
    if (status.pendingMutationCount === 0) pendingSince = null;
    else pendingSince ??= now;
    const terminal = status.phase === "error" || status.phase === "reset-required";
    // Quarantining clears the provider’s in-flight slot; retain that exact draft identity.
    failedMutationId = terminal ? (status.inFlightMutationId ?? failedMutationId) : undefined;
    const mutationId = failedMutationId ?? status.inFlightMutationId;
    const delayed = pendingSince !== null && now - pendingSince >= 8000;
    const actionable =
      status.phase !== "closed" && status.phase !== "closing" && (terminal || delayed);
    const nextSignature = actionable
      ? JSON.stringify([status.phase, status.error, terminal, mutationId])
      : "";
    if (signature !== nextSignature) {
      signature = nextSignature;
      issues = actionable
        ? [
            {
              kind: "save",
              id: mutationId
                ? contentRecoveryIssueId(
                    scope,
                    scope.storeEpoch,
                    `canvas:${scope.documentId}:${mutationId}`,
                  )
                : `${contentRoutingIdentityKey(scope)}\0${scope.storeEpoch}\0canvas:${scope.documentId}:${scope.generation}`,
              scope,
              location: {
                libraryId: scope.libraryId,
                routingContext: scope.routingContext,
                target: { kind: "canvas", canvasId: scope.ownerBlockId },
                label: getIntl().formatMessage({
                  id: "lib.canvasContentIssues.canvas",
                  defaultMessage: "Canvas",
                }),
              },
              title: terminal
                ? getIntl().formatMessage({
                    id: "lib.canvasContentIssues.attention",
                    defaultMessage: "Canvas changes need attention",
                  })
                : getIntl().formatMessage({
                    id: "lib.canvasContentIssues.saving",
                    defaultMessage: "Still saving Canvas changes",
                  }),
              detail:
                status.error?.message ??
                getIntl().formatMessage({
                  id: "lib.canvasContentIssues.pending",
                  defaultMessage:
                    "The save is taking longer than expected. Its result is not yet confirmed.",
                }),
              actions: terminal
                ? [
                    {
                      kind: "review",
                      label: getIntl().formatMessage({
                        id: "lib.canvasContentIssues.review",
                        defaultMessage: "Review edits",
                      }),
                      scope,
                      documentId: scope.documentId,
                      prepare: provider.checkpointRecovery,
                      exportLocal: () => exportCanvasRecovery(provider, scope),
                    },
                    {
                      kind: "run",
                      label: getIntl().formatMessage({
                        id: "lib.canvasContentIssues.export",
                        defaultMessage: "Export recovery",
                      }),
                      run: () => exportCanvasRecovery(provider, scope),
                    },
                  ]
                : [
                    {
                      kind: "run",
                      label: getIntl().formatMessage({
                        id: "lib.canvasContentIssues.retry",
                        defaultMessage: "Retry save",
                      }),
                      run: () => provider.connect(),
                    },
                  ],
            },
          ]
        : [];
      listeners.forEach((listener) => listener());
    }
    if (
      !actionable &&
      pendingSince !== null &&
      status.phase !== "closed" &&
      status.phase !== "closing"
    )
      timer = setTimeout(update, 1000);
  };
  const unregister = contentEditIssues.register({
    getIssues: () => issues,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const unsubscribe = provider.subscribeStatus(update);
  update();
  return () => {
    clearTimeout(timer);
    unsubscribe();
    unregister();
  };
}
