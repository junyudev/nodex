import { keepNestedEditorKeys } from "@/lib/react-event-ownership";
import { useIntl } from "@/lib/i18n";
import { registerShortcutYield, surfaceYieldsShortcut } from "@/lib/keyboard-action-runtime";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { canvasYieldsShortcut } from "@/lib/canvas-shortcuts";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { isRemoteSpace } from "@/lib/renderer-space";
import { RecoveryEntry } from "@/features/document-recovery/recovery-entry";
import { exportCanvasRecovery } from "@/lib/canvas-content-issues";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import "@excalidraw/excalidraw/index.css";
import {
  loadExcalidraw,
  RegisteredOwnedBlockDocumentBoundary,
  compactCanvasScene,
  createCanvasSceneSyncAdapter,
  createDefaultCanvasSceneOutbox,
  useTheme,
  readCanvasSceneCompaction,
} from "../board/canvas-view-deps";
import {
  getPageIdFromElement,
  getPageTitleHintFromElement,
  isCardElement,
} from "@/lib/canvas-card-elements";
import type { PortableCanvasScene } from "../../../shared/block-documents";
import {
  CanvasBinaryFileResolver,
  createCanvasFileBridge,
  subscribeCanvasFileAuthority,
  type CanvasBinaryFiles,
} from "@/lib/canvas-assets";
import { CanvasSceneBinding } from "@/lib/canvas-scene-binding";
import { CanvasSceneProvider } from "@/lib/canvas-scene-provider";
import { canvasDocumentSessionRegistry } from "@/lib/canvas-document-session";
import type {
  ContentRoutingContext,
  ContentPageNavigationTarget,
} from "../../../shared/content-routing-context";
import { canvasSceneSurfaceRegistry } from "@/lib/canvas-scene-surface-runtime";
import type { ReadyRegisteredOwnedBlockDocumentDescriptor } from "@/lib/owned-block-document";
import { CanvasDocumentState } from "../board/canvas-document-state";
import {
  createCanvasPresenceController,
  type CanvasPresenceController,
} from "@/lib/canvas-presence-controller";
import {
  createCanvasViewportPersistence,
  readCanvasViewportPreference,
  type CanvasViewportPersistence,
} from "@/lib/canvas-presentation-preference";

const ExcalidrawLazy = lazy(async () => {
  const mod = await loadExcalidraw();
  return { default: mod.Excalidraw };
});

const collaborationPromise = loadExcalidraw().then((mod) => ({
  reconcileElements: mod.reconcileElements,
  CaptureUpdateAction: mod.CaptureUpdateAction,
}));

export type CanvasOpenPageInput = ContentPageNavigationTarget;

export interface CanvasDocumentSurfaceProps {
  readonly routingContext: ContentRoutingContext;
  readonly canvasBlockId: string;
  readonly surfaceKey: string;
  readonly viewportPreferenceScope: string;
  readonly variant: "inline" | "stage";
  readonly active: boolean;
  readonly onOpenPage?: (input: CanvasOpenPageInput) => void;
}

export function CanvasDocumentSurface({
  routingContext,
  canvasBlockId,
  surfaceKey,
  viewportPreferenceScope,
  variant,
  active,
  onOpenPage,
}: CanvasDocumentSurfaceProps) {
  const intl = useIntl();
  if (!active) return null;
  return (
    <RegisteredOwnedBlockDocumentBoundary
      routingContext={routingContext}
      ownerBlockId={canvasBlockId}
    >
      {(model, controls) => {
        if (model.status === "loading") {
          return (
            <CanvasDocumentState
              status="loading"
              label={intl.formatMessage({
                id: "components.canvasDocumentSurface.opening",
                defaultMessage: "Opening canvas…",
              })}
            />
          );
        }
        if (model.status === "error") {
          return (
            <CanvasDocumentState
              status="error"
              message={model.error.message}
              onRetry={() => void controls.reload()}
            />
          );
        }
        const descriptor = model.descriptor;
        if (descriptor.sync.kind !== "canvas_scene") {
          return (
            <CanvasDocumentState
              status="error"
              message={intl.formatMessage({
                id: "components.canvasDocumentSurface.invalidEngine",
                defaultMessage: "Canvas requires the scene-native sync engine",
              })}
              onRetry={() => void controls.reload()}
            />
          );
        }
        return (
          <CanvasEditor
            key={JSON.stringify([
              model.descriptor.storeEpoch,
              model.descriptor.documentId,
              viewportPreferenceScope,
            ])}
            surfaceKey={surfaceKey}
            viewportPreferenceScope={viewportPreferenceScope}
            variant={variant}
            descriptor={descriptor as CanvasEditorProps["descriptor"]}
            onReload={controls.reload}
            onOpenPage={onOpenPage}
          />
        );
      }}
    </RegisteredOwnedBlockDocumentBoundary>
  );
}

interface CanvasEditorProps extends Omit<
  CanvasDocumentSurfaceProps,
  "active" | "routingContext" | "canvasBlockId"
> {
  readonly descriptor: ReadyRegisteredOwnedBlockDocumentDescriptor & {
    readonly sync: { readonly kind: "canvas_scene" };
  };
  readonly onReload: () => Promise<void>;
}

function CanvasEditor({
  surfaceKey,
  viewportPreferenceScope,
  variant,
  descriptor,
  onReload,
  onOpenPage,
}: CanvasEditorProps) {
  const intl = useIntl();
  const { resolved: themeResolved } = useTheme();
  const excalidrawApiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const bindingRef = useRef<CanvasSceneBinding | null>(null);
  const presenceRef = useRef<CanvasPresenceController | null>(null);
  const viewportPersistenceRef = useRef<CanvasViewportPersistence | null>(null);
  const [documentClientSessionId] = useState(
    () => `canvas-document:${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`,
  );
  const [presenceClientSessionId] = useState(
    () => `canvas-surface:${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`,
  );
  const [restoredViewport] = useState(() =>
    readCanvasViewportPreference({
      storeEpoch: descriptor.storeEpoch,
      documentId: descriptor.documentId,
      preferenceScope: viewportPreferenceScope,
    }),
  );
  const [resolvedScene, setResolvedScene] = useState<{
    readonly materialization: PortableCanvasScene;
    readonly files: CanvasBinaryFiles;
  } | null>(null);
  const [fileReadGeneration, setFileReadGeneration] = useState(0);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const exportRecoveryRef = useRef<(() => Promise<void>) | null>(null);
  const retrySceneRef = useRef<(() => void) | null>(null);
  const latestElementsRef = useRef<readonly OrderedExcalidrawElement[]>([]);
  const [writeFrozen, setWriteFrozen] = useState(false);

  const yieldUnusedShortcuts = useCallback(
    (boundary: HTMLDivElement) =>
      registerShortcutYield(boundary, (event, platform) => {
        const state = excalidrawApiRef.current?.getAppState();
        // Text under edit is the selected shape, and its editor indents with the bracket chords.
        const selectedShapes = state?.editingTextElement
          ? 1
          : Object.keys(state?.selectedElementIds ?? {}).length;
        return canvasYieldsShortcut(event, platform, selectedShapes);
      }),
    [],
  );

  const handleExcalidrawAPI = useCallback((api: ExcalidrawImperativeAPI) => {
    excalidrawApiRef.current = api;
    const collaborators = presenceRef.current?.getCollaborators();
    if (!collaborators) return;
    void collaborationPromise.then(({ CaptureUpdateAction }) => {
      if (excalidrawApiRef.current !== api) return;
      api.updateScene({
        collaborators: new Map(collaborators),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    });
  }, []);

  const handleViewportChange = useCallback(
    (scrollX: number, scrollY: number, zoom: AppState["zoom"]) => {
      viewportPersistenceRef.current?.observe({
        scrollX,
        scrollY,
        zoom: zoom.value,
      });
    },
    [],
  );

  const generateIdForFile = useCallback(
    () =>
      globalThis.crypto?.randomUUID?.() ??
      `canvas-file:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`,
    [],
  );

  useLayoutEffect(() => {
    const persistence = createCanvasViewportPersistence({
      storeEpoch: descriptor.storeEpoch,
      documentId: descriptor.documentId,
      preferenceScope: viewportPreferenceScope,
    });
    viewportPersistenceRef.current = persistence;
    const flushCurrentViewport = (): void => {
      const appState = excalidrawApiRef.current?.getAppState();
      if (appState) {
        persistence.observe({
          scrollX: appState.scrollX,
          scrollY: appState.scrollY,
          zoom: appState.zoom.value,
        });
      }
      persistence.flush();
    };
    window.addEventListener("beforeunload", flushCurrentViewport);
    return () => {
      window.removeEventListener("beforeunload", flushCurrentViewport);
      flushCurrentViewport();
      persistence.dispose();
      if (viewportPersistenceRef.current === persistence) {
        viewportPersistenceRef.current = null;
      }
    };
  }, [descriptor.documentId, descriptor.storeEpoch, viewportPreferenceScope]);

  useEffect(() => {
    let active = true;
    let preferencesRevision = 0;
    const fileBridge = createCanvasFileBridge(
      {
        libraryId: descriptor.libraryId,
        storeEpoch: descriptor.storeEpoch,
        contentRoutingContext: descriptor.routingContext,
      },
      (file) => ({ kind: "canvas", canvas_id: descriptor.ownerBlockId, scene_file_id: file.id }),
    );
    const fileResolver = new CanvasBinaryFileResolver(fileBridge);
    let binding: CanvasSceneBinding | null = null;
    let presence: CanvasPresenceController | null = null;
    const documentSession = canvasDocumentSessionRegistry.acquire({
      libraryId: descriptor.libraryId,
      routingContext: descriptor.routingContext,
      ownerBlockId: descriptor.ownerBlockId,
      documentId: descriptor.documentId,
      storeEpoch: descriptor.storeEpoch,
      generation: descriptor.generation,
      createProvider: ({ onScene, onPresence }) =>
        new CanvasSceneProvider({
          libraryId: descriptor.libraryId,
          routingContext: descriptor.routingContext,
          documentId: descriptor.documentId,
          clientSessionId: documentClientSessionId,
          expectedStoreEpoch: descriptor.storeEpoch,
          expectedGeneration: descriptor.generation,
          adapter: createCanvasSceneSyncAdapter({
            libraryId: descriptor.libraryId,
            routingContext: descriptor.routingContext,
          }),
          outbox: createDefaultCanvasSceneOutbox(descriptor.libraryId),
          onScene,
          onPresence,
        }),
    });
    const provider = documentSession.provider;
    const unsubscribeStatus = provider.subscribeStatus(() => {
      if (!active) return;
      const status = provider.getStatus();
      const frozen =
        status.writeFrozen ||
        status.phase === "reset-required" ||
        status.phase === "error" ||
        status.phase === "closing" ||
        status.phase === "closed";
      setWriteFrozen(frozen);
      presence?.setEnabled(
        !frozen && status.connected && (status.phase === "ready" || status.phase === "saving"),
      );
      if (status.error) setSceneError(status.error.message);
    });
    presence = createCanvasPresenceController({
      publish: (clock, state) => provider.publishPresenceFor(presenceClientSessionId, clock, state),
      onCollaborators: (collaborators) => {
        if (!active) return;
        const api = excalidrawApiRef.current;
        if (!api) return;
        void collaborationPromise.then(({ CaptureUpdateAction }) => {
          if (!active || excalidrawApiRef.current !== api) return;
          api.updateScene({
            collaborators: new Map(collaborators),
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        });
      },
    });
    presence.setEnabled(false);
    presenceRef.current = presence;
    const updateIdleState = (): void => {
      if (!presence) return;
      if (document.visibilityState === "hidden") {
        presence.setIdle("away");
        return;
      }
      presence.setIdle(document.hasFocus() ? "active" : "idle");
    };
    const handleWindowFocus = (): void => updateIdleState();
    const handleWindowBlur = (): void => updateIdleState();
    document.addEventListener("visibilitychange", updateIdleState);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("blur", handleWindowBlur);
    binding = new CanvasSceneBinding({
      provider,
      assetDependencies: fileBridge,
      stagedFileCatalog: documentSession.stagedFileCatalog,
      onRemoteScene: (scene) => {
        void presentScene(scene);
      },
      onError: (error) => {
        if (active) setSceneError(error.message);
      },
    });
    bindingRef.current = binding;
    let fileAuthorityReloading = false;
    const releaseFileAuthority = subscribeCanvasFileAuthority(
      {
        libraryId: descriptor.libraryId,
        storeEpoch: descriptor.storeEpoch,
        contentRoutingContext: descriptor.routingContext,
      },
      { canvasId: descriptor.ownerBlockId, documentId: descriptor.documentId },
      () => {
        if (!active) return;
        if (fileAuthorityReloading) return;
        fileAuthorityReloading = true;
        preferencesRevision += 1;
        fileResolver.clear();
        excalidrawApiRef.current = null;
        setResolvedScene(null);
        setFileReadGeneration((value) => value + 1);
        void (async () => {
          await runWithCleanup(
            async () => {
              await binding?.persistDurable();
            },
            {
              onError: async () => {
                await provider.checkpointRecovery();
              },
            },
          );
          await onReload();
        })().catch((error: unknown) => {
          if (active) setSceneError(error instanceof Error ? error.message : String(error));
        });
      },
    );
    const unsubscribeScene = documentSession.subscribeScene(binding.presentRemoteScene);
    const unsubscribePresence = documentSession.subscribePresence(presence.receive);
    const runtime = canvasSceneSurfaceRegistry.acquire({
      key: surfaceKey,
      descriptor,
      provider,
      connectDocumentSession: documentSession.connect,
      presence,
      binding,
      fileResolver,
      releaseDocumentSession: documentSession.release,
      maintainIfIdle: async () => {
        if (isRemoteSpace()) return;
        const request = {
          routingContext: descriptor.routingContext,
          documentId: descriptor.documentId,
          clientSessionId: documentClientSessionId,
        };
        const eligibility = await readCanvasSceneCompaction(request);
        if (!eligibility.ok || !eligibility.value.eligible) return;
        await compactCanvasScene({
          ...request,
          mutationId:
            globalThis.crypto?.randomUUID?.() ?? `canvas-maintenance:${Date.now().toString(36)}`,
          trigger: "automatic_idle",
        });
      },
      disposeSubscriptions: () => {
        releaseFileAuthority();
        unsubscribeScene();
        unsubscribePresence();
        unsubscribeStatus();
        document.removeEventListener("visibilitychange", updateIdleState);
        window.removeEventListener("focus", handleWindowFocus);
        window.removeEventListener("blur", handleWindowBlur);
      },
    });

    async function presentScene(materialization: PortableCanvasScene): Promise<void> {
      preferencesRevision += 1;
      const revision = preferencesRevision;
      return await runWithCleanup(
        async () => {
          const [files, collaboration] = await Promise.all([
            fileResolver.resolve(materialization.files),
            collaborationPromise,
          ]);
          if (!active || revision !== preferencesRevision) return;

          const api = excalidrawApiRef.current;
          if (!api) {
            setResolvedScene({ materialization, files });
            setSceneError(null);
            return;
          }

          const localElements = api.getSceneElementsIncludingDeleted();
          const remoteElements = materialization.elements as unknown as Parameters<
            typeof collaboration.reconcileElements
          >[1];
          const reconciled = collaboration.reconcileElements(
            localElements,
            remoteElements,
            api.getAppState(),
          );
          binding?.acceptRemotePresentation(reconciled);
          api.addFiles(Object.values(files) as unknown as BinaryFileData[]);
          api.updateScene({
            elements: reconciled,
            appState: materialization.appState as unknown as AppState,
            captureUpdate: collaboration.CaptureUpdateAction.NEVER,
          });
          latestElementsRef.current = reconciled;
          setResolvedScene({ materialization, files });
          setSceneError(null);
        },
        {
          onError: async (error: unknown) => {
            if (!active || revision !== preferencesRevision) return;
            setSceneError(error instanceof Error ? error.message : String(error));
          },
        },
      );
    }

    const retry = (): void => {
      void (async () => {
        const api = excalidrawApiRef.current;
        const currentStatus = provider.getStatus();
        if (api && currentStatus.phase !== "reset-required" && currentStatus.phase !== "error") {
          await binding.submitLocalScene({
            elementsIncludingDeleted: api.getSceneElementsIncludingDeleted(),
            appState: api.getAppState() as unknown as Record<string, unknown>,
            binaryFiles: api.getFiles() as unknown as CanvasBinaryFiles,
          }).committed;
        }
        const status = provider.getStatus();
        if (status.phase === "reset-required" || status.phase === "error") {
          // Retiring a failed replica must preserve its pending intents first.
          await provider.checkpointRecovery();
          await onReload();
          return;
        }
        await provider.connect();
        await presentScene(binding.getCurrentScene());
      })().catch((error: unknown) => {
        if (!active) return;
        setSceneError(error instanceof Error ? error.message : String(error));
      });
    };
    const exportRecovery = async (): Promise<void> => {
      await exportCanvasRecovery(provider, descriptor);
    };
    exportRecoveryRef.current = exportRecovery;
    retrySceneRef.current = retry;
    void runtime.connect().catch((error: unknown) => {
      if (active) setSceneError(error instanceof Error ? error.message : String(error));
    });

    return () => {
      active = false;
      if (exportRecoveryRef.current === exportRecovery) exportRecoveryRef.current = null;
      if (retrySceneRef.current === retry) retrySceneRef.current = null;
      if (bindingRef.current === binding) bindingRef.current = null;
      if (presenceRef.current === presence) presenceRef.current = null;
      void canvasSceneSurfaceRegistry.release(surfaceKey, runtime).catch(() => undefined);
    };
  }, [descriptor, documentClientSessionId, onReload, presenceClientSessionId, surfaceKey]);

  // Excalidraw renders a native link badge on elements with a `link` property.
  // Clicking that badge fires onLinkOpen — we intercept to open the page-stage.
  const handleLinkOpen = useCallback(
    (element: any, event: any) => {
      if (!isCardElement(element)) return;
      event.preventDefault();

      const pageId = getPageIdFromElement(element);
      if (!pageId) return;

      onOpenPage?.({
        pageId,
        titleSnapshot: getPageTitleHintFromElement(element),
      });
    },
    [onOpenPage],
  );

  const handlePointerUpdate = useCallback(
    (payload: {
      readonly pointer: {
        readonly x: number;
        readonly y: number;
        readonly tool: "pointer" | "laser";
      };
      readonly button: "down" | "up";
    }) => {
      presenceRef.current?.updatePointer({
        ...payload.pointer,
        button: payload.button,
      });
    },
    [],
  );

  // Excalidraw observations become mergeable scene mutations with explicit tombstones.
  const handleChange = useCallback(
    (elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      const api = excalidrawApiRef.current;
      const binding = bindingRef.current;
      presenceRef.current?.updateSelection(
        Object.entries(appState.selectedElementIds ?? {})
          .filter(([, selected]) => selected)
          .map(([elementId]) => elementId),
      );
      if (!api || !binding || writeFrozen) return;
      latestElementsRef.current = elements;
      void binding
        .submitLocalScene({
          elementsIncludingDeleted: api.getSceneElementsIncludingDeleted(),
          appState: appState as unknown as Record<string, unknown>,
          binaryFiles: files as unknown as CanvasBinaryFiles,
        })
        .committed.catch((error: unknown) => {
          setSceneError(error instanceof Error ? error.message : String(error));
        });
    },
    [writeFrozen],
  );

  if (!resolvedScene) {
    if (!sceneError) {
      return (
        <CanvasDocumentState
          status="loading"
          label={intl.formatMessage({
            id: "components.canvasDocumentSurface.openingAssets",
            defaultMessage: "Opening canvas assets…",
          })}
        />
      );
    }
    return (
      <CanvasDocumentState
        status="error"
        message={sceneError}
        onRetry={() => retrySceneRef.current?.()}
      />
    );
  }

  return (
    <div
      className={
        variant === "inline"
          ? "h-full min-h-0 w-full"
          : "h-full min-h-0 w-full px-4 pb-[calc(var(--right-panel-composer-overlay-reserve,0px)+var(--spacing)*4)]"
      }
    >
      <div className="flex justify-end py-1">
        <RecoveryEntry
          scope={{ libraryId: descriptor.libraryId, routingContext: descriptor.routingContext }}
          documentId={descriptor.documentId}
          refreshKey={sceneError ?? undefined}
          exportLocal={async () => {
            await exportRecoveryRef.current?.();
          }}
        />
      </div>
      {sceneError ? (
        <div
          role="alert"
          className="mb-2 flex items-center justify-between gap-3 text-xs text-(--foreground-secondary)"
        >
          <span className="truncate">{sceneError}</span>
          <button
            type="button"
            className="shrink-0 text-(--foreground) underline"
            onClick={() => retrySceneRef.current?.()}
          >
            {intl.formatMessage({
              id: "components.canvasDocumentSurface.retrySync",
              defaultMessage: "Retry sync",
            })}
          </button>
        </div>
      ) : null}
      <Suspense
        fallback={
          <div className="flex h-full flex-1 items-center justify-center">
            <div className="text-sm text-(--foreground-secondary)">
              {intl.formatMessage({
                id: "components.canvasDocumentSurface.loadingEditor",
                defaultMessage: "Loading Excalidraw...",
              })}
            </div>
          </div>
        }
      >
        {/* Excalidraw's fixed, viewport-sized SVG layer must remain visual-only. */}
        <div
          ref={yieldUnusedShortcuts}
          data-excalidraw-embed-boundary={variant}
          data-canvas-surface-key={surfaceKey}
          className="h-full min-h-0 overflow-hidden rounded-lg border border-(--border) [&_.excalidraw_.SVGLayer]:absolute! [&_.excalidraw_.SVGLayer]:inset-0! [&_.excalidraw_.SVGLayer]:size-full! [&_.excalidraw_.SVGLayer]:pointer-events-none! [&_.excalidraw_.SVGLayer_svg]:pointer-events-none!"
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDownCapture={(event) => {
            // The app had its turn with this chord, and the drawing engine would misread it.
            if (surfaceYieldsShortcut(event.nativeEvent, resolveCodexRendererCommandPlatform())) {
              event.stopPropagation();
            }
          }}
          onKeyDown={keepNestedEditorKeys}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <ExcalidrawLazy
            key={fileReadGeneration}
            name={surfaceKey}
            excalidrawAPI={handleExcalidrawAPI}
            initialData={{
              elements: resolvedScene.materialization
                .elements as unknown as readonly OrderedExcalidrawElement[],
              appState: {
                ...resolvedScene.materialization.appState,
                ...(restoredViewport
                  ? {
                      scrollX: restoredViewport.scrollX,
                      scrollY: restoredViewport.scrollY,
                      zoom: {
                        value: restoredViewport.zoom,
                      } as AppState["zoom"],
                    }
                  : {}),
                theme: themeResolved,
              },
              files: resolvedScene.files as unknown as BinaryFiles,
              scrollToContent: restoredViewport ? false : undefined,
            }}
            theme={themeResolved}
            isCollaborating
            viewModeEnabled={writeFrozen}
            onChange={handleChange}
            onScrollChange={handleViewportChange}
            onPointerUpdate={handlePointerUpdate}
            onLinkOpen={handleLinkOpen}
            generateIdForFile={generateIdForFile}
            UIOptions={{
              canvasActions: {
                loadScene: false,
              },
            }}
          />
        </div>
      </Suspense>
    </div>
  );
}
