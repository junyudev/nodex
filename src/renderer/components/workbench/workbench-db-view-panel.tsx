import { viewLabel } from "@/lib/database-labels";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { getIntl, useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { CanvasIcon, PlusIcon } from "@/components/shared/icons";
import { SlidersHorizontal } from "@/components/shared/icons/generic-icons";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { NodexIconButton } from "@/components/ui/button";
import type { WorkbenchTabProjection } from "@/lib/types";
import { useBoard } from "@/lib/use-board";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import type {
  DatabaseViewConditionalColorRule,
  DatabaseViewField,
  DatabaseViewRules,
  EffectiveDatabaseView,
} from "../../../shared/database-kernel";
import {
  compactDatabaseViewPresentationOverride,
  compactDatabaseViewRulesOverride,
  resolveEffectiveDatabaseView,
} from "../../../shared/database-view-presentation";
import {
  clearDatabaseViewRulesOverrideScope,
  effectiveDatabaseViewFilter,
  type DatabaseViewRuleScope,
} from "../../../shared/database-view-rules";
import { useDatabaseViewRulesController } from "@/lib/use-database-view-rules-controller";
import type { ColumnPaginationState } from "@/lib/board-store";
import type {
  DatabaseViewDisclosureTargetV2,
  DatabaseViewRecordV2,
} from "../../../shared/database-module-v2";
import { DbViewToolbar, type DbViewToolbarItem } from "./db-view-toolbar";
import { DatabaseViewSurface } from "./database-view-surface";
import { DatabaseList } from "./database-list/database-list";
import { DatabaseViewRulesBar, DatabaseViewRuleToolbarControls } from "./database-view-rules-bar";
import { usePropertyOptionRegistries } from "@/components/database/use-property-option-registries";
import { collectRequiredPropertyOptionIds } from "@/lib/database-option-registry-requirements";
import { useDatabaseViewPersonalPreference } from "@/lib/database-view-personal-preferences";
import type { WorkbenchViewContentBinding } from "@/lib/workbench-view-content";
import { resolveDatabaseViewPresentationActivity } from "@/lib/database-view-presentation-activity";
import { useWorkbenchDatabaseViewPresentation } from "@/lib/use-workbench-database-view-presentation";
import type { WorkbenchDatabaseViewPresentationRegistration } from "@/lib/workbench-database-view-presentation";
import { useWorkbenchProfilePreferences } from "@/lib/use-workbench-profile-preferences";
import { publishDatabaseView, publishPersonalDatabaseView } from "@/lib/database-view-publication";
import {
  duplicateDatabaseViewOperation,
  reorderDatabaseViewOperation,
} from "@/lib/database-settings-operations";
import { writeTextToClipboard } from "@/lib/clipboard";
import type { OpenPageTabHandler } from "./workbench-page-stage-panel";
import { primaryCanvasBlockId } from "../../../shared/block-documents";
import type { OpenCanvasStageHandler } from "@/lib/use-workbench-panel-openers";
import { supportedDatabaseIntrinsicFields } from "@/lib/database-intrinsic-field-registry";
import type { Project } from "@/lib/types";
import type { NfmSendToThreadPreferredTarget } from "@/components/board/editor/nfm-send-to-thread-menu-model";
import type { OpenPageInNewChatInput, SendPageToChatInput } from "@/lib/page-chat-actions";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { materializePageCreateTarget } from "@/lib/page-create-target";
import {
  registerPageCreateTarget,
  unregisterPageCreateTarget,
} from "@/lib/page-create-target-registry";
import { requestPageCreate } from "@/lib/page-create-workflow";
import { deletePage } from "@/lib/page-delete-command";
import { toast } from "@/components/ui/toast";
import { isWorkflowStatus } from "../../../shared/workflow-status";
import {
  useDatabaseViewMutationHistory,
  type DatabaseViewMutationHistory,
} from "./database-view-mutation-history";
import type { DatabaseViewPageActionPort } from "./database-view-page-actions";
import type { DatabaseViewPageOpenHandler } from "./database-view-page-open";
import { usePageDetailPrefetch } from "@/lib/page-detail-store";
import {
  DatabasePageChatActivityBoundary,
  useDatabasePageChatActivityRuntime,
} from "./database-page-chat-activity-runtime";
import { useDatabaseSettingsRuntime } from "./database-settings/use-database-settings-runtime";
import {
  DatabaseSettingsRail,
  databaseViewLayoutIcon,
} from "./database-settings/database-settings-rail";
import {
  backDatabaseSettingsRoute,
  openDatabaseSettingsRoute,
  pushDatabaseSettingsRoute,
  reconcileDatabaseSettingsRouteStack,
  replaceDatabaseSettingsRoute,
  type DatabaseSettingsRoute,
  type DatabaseSettingsRouteStack,
} from "./database-settings/database-settings-route";
import { parseDatabaseId, parseDatabaseViewId } from "../../../shared/database-identities";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { writePortableMarkdown } from "../../../shared/nodex-markdown";
import { DatabaseViewDeleteConfirmationDialog } from "./database-view-action-menu";
import { useApplicationPending } from "@/bootstrap/application-surface";

const EMPTY_DATABASE_PROPERTIES = [] as const;
const EMPTY_DATABASE_VIEW_RULES: DatabaseViewRules = Object.freeze({
  propertyFilters: [],
  advancedFilter: null,
  sorts: [],
});

export function DatabaseViewTabSurface({
  toolbar,
  children,
}: {
  readonly toolbar: ComponentProps<typeof DbViewToolbar>;
  readonly children: ReactNode;
}) {
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-token-main-surface-primary">
      <DbViewToolbar {...toolbar} />
      {children}
    </div>
  );
}

export function DatabaseViewTabContent(props: Parameters<typeof DatabaseViewTabBody>[0]) {
  return (
    <DatabasePageChatActivityBoundary model={props.model}>
      <DatabaseViewTabBody {...props} />
    </DatabasePageChatActivityBoundary>
  );
}

function DatabaseViewTabBody({
  workbenchContent,
  model,
  canonicalModel,
  canonicalReadGeneration,
  effectivePresentation,
  rowsPresentation,
  onRetryRows,
  groupPagination,
  onLoadMoreGroup,
  activeSearchQuery,
  rulesBar,
  overlay,
  settingsRail,
  onOpenPage,
  onPrepareOpenPage,
  pageActionPort,
  onCommitted,
  keyboardSurface,
  presentedPageIds,
  initialSelectedPageIds,
  onSelectedPageIdsChange,
  collapsedOccurrenceKeys,
  onOccurrenceDisclosureChange,
  forcedDisplayField,
  pageCreateSurfaceId,
  onRequestCreatePage,
  mutationHistory: providedMutationHistory,
}: {
  readonly workbenchContent?: WorkbenchViewContentBinding;
  readonly model: DatabaseViewRenderModel;
  readonly canonicalModel?: DatabaseViewRenderModel;
  readonly canonicalReadGeneration?: number;
  readonly effectivePresentation?: EffectiveDatabaseView;
  readonly rowsPresentation?: EffectiveDatabaseView;
  readonly onRetryRows?: () => void;
  readonly groupPagination?: ReadonlyMap<string, ColumnPaginationState>;
  readonly onLoadMoreGroup?: (scopeKey: string) => Promise<void> | void;
  readonly activeSearchQuery: string;
  readonly rulesBar?: ReactNode;
  readonly overlay?: ReactNode;
  readonly settingsRail?: ReactNode;
  readonly onOpenPage: DatabaseViewPageOpenHandler;
  /** A pointer pressed on a Page row or card: warm what its Page Stage will need. */
  readonly onPrepareOpenPage?: (pageId: string) => void;
  readonly pageActionPort?: DatabaseViewPageActionPort;
  readonly onCommitted?: (cursor?: {
    readonly storeEpoch: string;
    readonly commitSeq: number;
  }) => void | Promise<void>;
  readonly keyboardSurface?: {
    readonly surfaceId: string;
    readonly presentationId: string;
  };
  readonly presentedPageIds?: ReadonlySet<string>;
  readonly initialSelectedPageIds?: ReadonlySet<string>;
  readonly onSelectedPageIdsChange?: (pageIds: ReadonlySet<string>) => void;
  readonly collapsedOccurrenceKeys?: readonly string[];
  readonly onOccurrenceDisclosureChange?: (
    target: DatabaseViewDisclosureTargetV2,
    collapsed: boolean,
  ) => void;
  readonly forcedDisplayField?: DatabaseViewField | null;
  readonly pageCreateSurfaceId?: string;
  readonly onRequestCreatePage?: (groupKey: string) => void;
  readonly mutationHistory?: DatabaseViewMutationHistory;
}) {
  const pageChatRuntime = useDatabasePageChatActivityRuntime();
  const mutationHistory = useDatabaseViewMutationHistory(model, providedMutationHistory);
  const presentation = effectivePresentation ?? {
    layout: model.query.view.layout,
    rules: model.query.view.config.rules,
    presentation: model.query.view.config.presentation,
  };
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {rulesBar}
        <div
          className="relative min-h-0 flex-1 overflow-hidden"
          onPointerDownCapture={(event) => {
            if (event.button !== 0 || !onPrepareOpenPage) return;
            const target = event.target instanceof Element ? event.target : null;
            const pageId = target
              ?.closest<HTMLElement>("[data-database-view-page-id]")
              ?.getAttribute("data-database-view-page-id");
            if (pageId) onPrepareOpenPage(pageId);
          }}
        >
          {overlay}
          {presentation.layout === "list" ? (
            <DatabaseList
              workbenchContent={workbenchContent}
              model={model}
              effectivePresentation={presentation}
              groupPagination={groupPagination}
              onLoadMoreGroup={onLoadMoreGroup}
              searchQuery={activeSearchQuery}
              onOpenPage={onOpenPage}
              pageActionPort={pageActionPort}
              onCommitted={onCommitted}
              presentedPageIds={presentedPageIds}
              initialSelectedPageIds={initialSelectedPageIds}
              onSelectedPageIdsChange={onSelectedPageIdsChange}
              collapsedOccurrenceKeys={collapsedOccurrenceKeys}
              onOccurrenceDisclosureChange={onOccurrenceDisclosureChange}
              forcedDisplayField={forcedDisplayField}
              pageCreateSurfaceId={pageCreateSurfaceId}
              onRequestCreatePage={onRequestCreatePage}
              scrollStateKey={`database-view:${model.databaseViewId}:list`}
              mutationHistory={mutationHistory}
              pageChatActivityByPageId={pageChatRuntime.activityByPageId}
              onRemovePageChatRelation={pageChatRuntime.removeRelation}
            />
          ) : (
            <DatabaseViewSurface
              workbenchContent={workbenchContent}
              model={model}
              canonicalModel={canonicalModel}
              canonicalReadGeneration={canonicalReadGeneration}
              effectivePresentation={presentation}
              rowsPresentation={rowsPresentation}
              onRetryRows={onRetryRows}
              groupPagination={groupPagination}
              onLoadMoreGroup={onLoadMoreGroup}
              searchQuery={activeSearchQuery}
              onOpenPage={onOpenPage}
              pageActionPort={pageActionPort}
              onCommitted={onCommitted}
              keyboardSurface={keyboardSurface}
              presentedPageIds={presentedPageIds}
              initialSelectedPageIds={initialSelectedPageIds}
              onSelectedPageIdsChange={onSelectedPageIdsChange}
              pageCreateSurfaceId={pageCreateSurfaceId}
              onRequestCreatePage={onRequestCreatePage}
              mutationHistory={mutationHistory}
            />
          )}
        </div>
      </div>
      {settingsRail}
    </div>
  );
}

export function DbViewSessionTab({
  isActivePanelTab = true,
  workbenchPresentation,
  sessionId,
  tab,
  projects,
  activeSearchQuery,
  searchByProject,
  presentedPageIds,
  taskSearchOpenTick,
  setSearchQuery,
  onOpenPageTab,
  onOpenPageInNewChat,
  onOpenRelatedChat,
  onSendPageToChat,
  currentChat = null,
  onOpenCanvasStage,
  onSelectDatabaseView,
  targetLeafId,
}: {
  readonly isActivePanelTab?: boolean;
  readonly workbenchPresentation?: WorkbenchDatabaseViewPresentationRegistration;
  readonly sessionId: string;
  readonly tab: WorkbenchTabProjection;
  readonly projects: Project[];
  readonly activeSearchQuery: string;
  readonly searchByProject: Readonly<Record<string, string>>;
  readonly presentedPageIds: ReadonlySet<string>;
  readonly pageStageCloseRef: RefObject<(() => Promise<void>) | null>;
  readonly taskSearchOpenTick: number;
  readonly setSearchQuery: (projectId: string, value: string) => void;
  readonly onOpenPageTab: OpenPageTabHandler;
  readonly onOpenPageInNewChat?: (input: OpenPageInNewChatInput) => Promise<void> | void;
  readonly onOpenRelatedChat?: (sessionId: string) => Promise<void> | void;
  readonly onSendPageToChat?: (input: SendPageToChatInput) => Promise<void> | void;
  /** The chat whose Scene shows this View; its Page menus list it first. */
  readonly currentChat?: NfmSendToThreadPreferredTarget | null;
  readonly onOpenCanvasStage: OpenCanvasStageHandler;
  readonly onSelectDatabaseView?: (viewId: string, title: string) => void;
  readonly targetLeafId: string;
}) {
  const intl = useIntl();
  if (
    tab.kind !== "db_view" ||
    tab.config.routingContext.kind !== "project" ||
    tab.config.target.kind !== "database-view"
  ) {
    throw new Error(
      "Project Database View body requires an exact View with Project routing context",
    );
  }
  const projectId = tab.config.routingContext.projectId;
  const databaseViewId = tab.config.target.databaseViewId;
  const appHandle = useScopeHandle(appScope);
  const surfaceId = `database-view:${sessionId}:${tab.id}:${databaseViewId}`;
  const listClientSessionId = `${tab.id}:database-view`;
  const [listPageCreateRegistrationToken] = useState(() => crypto.randomUUID());
  const personalPreference = useDatabaseViewPersonalPreference(projectId, String(databaseViewId));
  const { databaseViewTabs, setDatabaseViewTabDisplayMode, setDatabaseViewRuleBarOpen } =
    useWorkbenchProfilePreferences();
  const presentationOverride = personalPreference.presentationOverride;
  const rulesOverride = personalPreference.rulesOverride;
  const synchronizePreferenceStoreEpoch = personalPreference.synchronizeStoreEpoch;
  const runtime = useBoard({
    projectId,
    databaseViewId,
    presentationOverride,
    rulesOverride,
    presentationOverrideReady: !personalPreference.loading,
    enabled: !personalPreference.loading,
  });
  const databaseView = runtime.databaseView;
  const settings = useDatabaseSettingsRuntime({
    projectId,
    databaseId: databaseView?.databaseId ?? null,
    dataSourceId: databaseView?.dataSourceId ?? null,
    activeViewId: String(databaseViewId),
  });
  const mutationHistory = useDatabaseViewMutationHistory(databaseView);
  const [publishingPresentation, setPublishingPresentation] = useState(false);
  const [rulePublishError, setRulePublishError] = useState<string | null>(null);
  const [conditionalColorPreview, setConditionalColorPreview] = useState<{
    readonly viewId: string;
    readonly rules: readonly DatabaseViewConditionalColorRule[];
  } | null>(null);
  const presentationActivity = resolveDatabaseViewPresentationActivity({
    loading: personalPreference.loading,
    saving: personalPreference.saving,
    publishing: publishingPresentation,
  });
  const [taskSearchOpen, setTaskSearchOpen] = useState(false);
  const [settingsRouteStack, setSettingsRouteStack] = useState<DatabaseSettingsRouteStack | null>(
    null,
  );
  const [viewNameFocusRequest, setViewNameFocusRequest] = useState(0);
  const [deleteViewId, setDeleteViewId] = useState<string | null>(null);
  const settingsTriggerRef = useRef<HTMLDivElement | null>(null);
  const previousSettingsOwnerRef = useRef<{
    viewId: ReturnType<typeof parseDatabaseViewId>;
    dataSourceId: DatabaseViewRenderModel["dataSourceId"];
  } | null>(null);
  const ruleOptionRequirements = useMemo(
    () =>
      databaseView
        ? collectRequiredPropertyOptionIds({
            properties: databaseView.query.properties,
            rows: databaseView.query.rows,
            filter: effectiveDatabaseViewFilter(databaseView.query.view.config.rules),
          })
        : {},
    [databaseView],
  );
  const ruleOptionRegistries = usePropertyOptionRegistries({
    routingContext: databaseView?.routingContext ?? { kind: "project", projectId },
    properties: databaseView?.query.properties ?? EMPTY_DATABASE_PROPERTIES,
    requiredOptionIds: ruleOptionRequirements,
  });
  const [selectedPageIds, setSelectedPageIds] = useState<ReadonlySet<string>>(() => new Set());
  const taskSearchInputRef = useRef<HTMLInputElement | null>(null);
  const lastHandledTaskSearchOpenTickRef = useRef(taskSearchOpenTick);
  const searchQuery =
    searchByProject[projectId] ?? (projectId === tab.projectId ? activeSearchQuery : "");
  const presentationCapabilities = useMemo(
    () => ({
      properties:
        databaseView?.query.properties.map((property) => ({
          propertyId: property.propertyId,
          sortable: property.capabilities.sortable,
          groupable: property.capabilities.groupable,
          finite: property.valueType === "select" || property.valueType === "checkbox",
        })) ?? [],
      intrinsicFields: supportedDatabaseIntrinsicFields(),
      ...(databaseView?.query.properties.some((property) => property.propertyId === "status")
        ? { taskStatusPropertyId: "status" }
        : {}),
    }),
    [databaseView],
  );
  const durableEffectivePresentation = useMemo(
    () =>
      databaseView
        ? resolveEffectiveDatabaseView(
            databaseView.query.view.layout,
            databaseView.query.view.config.presentation,
            undefined,
            presentationCapabilities,
            databaseView.query.view.config.rules,
          )
        : null,
    [databaseView, presentationCapabilities],
  );
  const resolvedEffectivePresentation = useMemo(
    () =>
      databaseView
        ? resolveEffectiveDatabaseView(
            databaseView.query.view.layout,
            databaseView.query.view.config.presentation,
            presentationOverride,
            presentationCapabilities,
            databaseView.query.view.config.rules,
            rulesOverride,
          )
        : null,
    [databaseView, presentationCapabilities, presentationOverride, rulesOverride],
  );
  const { rowsRead } = runtime;
  const rowsPresentation = useMemo(
    () =>
      rowsRead
        ? resolveEffectiveDatabaseView(
            "board",
            rowsRead.config.presentation,
            rowsRead.preferencesOverride?.presentationOverride,
            presentationCapabilities,
            rowsRead.config.rules,
            rowsRead.preferencesOverride?.rulesOverride,
          )
        : undefined,
    [presentationCapabilities, rowsRead],
  );
  const effectivePresentation = useMemo(() => {
    if (
      !resolvedEffectivePresentation ||
      conditionalColorPreview?.viewId !== String(databaseViewId)
    ) {
      return resolvedEffectivePresentation;
    }
    return {
      ...resolvedEffectivePresentation,
      presentation: {
        ...resolvedEffectivePresentation.presentation,
        conditionalColors: conditionalColorPreview.rules,
      },
    };
  }, [conditionalColorPreview, databaseViewId, resolvedEffectivePresentation]);
  const debouncedSearchQuery = useDebouncedValue(searchQuery.trim(), 120);
  const boardSearchQuery = effectivePresentation?.layout === "board" ? debouncedSearchQuery : "";
  const setBoardSearchQuery = runtime.setSearchQuery;
  useEffect(() => {
    setBoardSearchQuery(boardSearchQuery);
  }, [boardSearchQuery, setBoardSearchQuery]);
  useEffect(() => () => setBoardSearchQuery(""), [setBoardSearchQuery]);
  const effectiveFilter = effectivePresentation
    ? effectiveDatabaseViewFilter(effectivePresentation.rules)
    : null;
  const currentProject = useMemo(
    () => projects.find((project) => project.id === projectId) ?? null,
    [projectId, projects],
  );
  const prefetchPageDetail = usePageDetailPrefetch(currentProject?.libraryId ?? null, projectId);
  const listPageCreateTarget = useMemo(
    () =>
      currentProject
        ? materializePageCreateTarget({
            surfaceId,
            panelTabId: tab.id,
            project: currentProject,
            databaseView,
            clientSessionId: listClientSessionId,
          })
        : null,
    [currentProject, databaseView, listClientSessionId, surfaceId, tab.id],
  );
  useEffect(() => {
    if (!listPageCreateTarget) {
      unregisterPageCreateTarget(appHandle, surfaceId, listPageCreateRegistrationToken);
      return;
    }
    registerPageCreateTarget(appHandle, listPageCreateRegistrationToken, listPageCreateTarget);
    return () => unregisterPageCreateTarget(appHandle, surfaceId, listPageCreateRegistrationToken);
  }, [appHandle, listPageCreateRegistrationToken, listPageCreateTarget, surfaceId]);
  const requestListPageCreate = useCallback(
    (groupKey: string) => {
      if (!isWorkflowStatus(groupKey)) return;
      if (!listPageCreateTarget) {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.workbenchDbViewPanel.createPageUnavailable",
            defaultMessage: "Page creation is unavailable until the Project is loaded.",
          }),
        );
        return;
      }
      requestPageCreate(appHandle, {
        target: listPageCreateTarget,
        origin: {
          surfaceId,
          panelTabId: tab.id,
          projectId,
          databaseViewId,
          kind: "header",
          columnId: groupKey,
        },
      });
    },
    [appHandle, databaseViewId, listPageCreateTarget, projectId, surfaceId, tab.id],
  );
  useEffect(() => {
    if (!databaseView) return;
    synchronizePreferenceStoreEpoch(databaseView.storeEpoch);
  }, [databaseView, synchronizePreferenceStoreEpoch]);
  const updateEffectivePresentation = useCallback(
    (next: EffectiveDatabaseView) => {
      if (!durableEffectivePresentation) return;
      const presentation = compactDatabaseViewPresentationOverride(
        durableEffectivePresentation,
        next,
      );
      runtime.setPresentationOverride(presentation);
      void personalPreference.setPresentationOverride(presentation);
    },
    [durableEffectivePresentation, personalPreference, runtime],
  );
  const updateEffectiveRules = useCallback(
    (next: DatabaseViewRules) => {
      if (!databaseView) return;
      const compact = compactDatabaseViewRulesOverride(databaseView.query.view.config.rules, next);
      runtime.setRulesOverride(compact);
      void personalPreference.setRulesOverride(compact);
    },
    [databaseView, personalPreference, runtime],
  );
  const ruleBarOpen = databaseViewTabs.ruleBarOpenByViewId[String(databaseViewId)] ?? false;
  const resetEffectiveRules = useCallback(
    (scope: DatabaseViewRuleScope) => {
      const remaining = clearDatabaseViewRulesOverrideScope(rulesOverride ?? {}, scope);
      runtime.setRulesOverride(remaining);
      void personalPreference.setRulesOverride(remaining);
    },
    [personalPreference, rulesOverride, runtime],
  );
  const publishEffectiveRules = useCallback(
    async (scope: DatabaseViewRuleScope) => {
      if (!databaseView || !effectivePresentation || publishingPresentation) return;
      setPublishingPresentation(true);
      setRulePublishError(null);
      await runWithCleanup(
        async () => {
          const publishFilters = scope === "filters" || scope === "all";
          const publishSorts = scope === "sorts" || scope === "all";
          const durableRules = databaseView.query.view.config.rules;
          const nextRules: DatabaseViewRules = {
            propertyFilters: publishFilters
              ? effectivePresentation.rules.propertyFilters
              : durableRules.propertyFilters,
            advancedFilter: publishFilters
              ? effectivePresentation.rules.advancedFilter
              : durableRules.advancedFilter,
            sorts: publishSorts ? effectivePresentation.rules.sorts : durableRules.sorts,
          };
          const committed = await publishPersonalDatabaseView(
            databaseView,
            { rules: nextRules },
            async () => {
              const current = await personalPreference.flushPreferences();
              return {
                ...current,
                rulesOverride:
                  clearDatabaseViewRulesOverrideScope(current.rulesOverride, scope) ?? {},
              };
            },
          );
          runtime.setRulesOverride(
            clearDatabaseViewRulesOverrideScope(committed.rulesOverride, scope),
          );
          personalPreference.acceptPreferencesCommitted(committed);
        },
        {
          cleanup: () => {
            setPublishingPresentation(false);
          },
          onError: (cause) => {
            setRulePublishError(
              cause instanceof Error
                ? cause.message
                : getIntl().formatMessage({
                    id: "workbench.workbenchDbViewPanel.rulesSaveFailed",
                    defaultMessage: "View rules could not be saved for everyone",
                  }),
            );
          },
        },
      );
    },
    [databaseView, effectivePresentation, personalPreference, publishingPresentation, runtime],
  );
  const rulesController = useDatabaseViewRulesController({
    ownerKey: String(databaseViewId),
    rules: effectivePresentation?.rules ?? EMPTY_DATABASE_VIEW_RULES,
    barOpen: ruleBarOpen,
    onBarOpenChange: (open) => setDatabaseViewRuleBarOpen(String(databaseViewId), open),
    onRulesChange: updateEffectiveRules,
    filtersPersonal:
      rulesOverride?.propertyFilters !== undefined || rulesOverride?.advancedFilter !== undefined,
    sortsPersonal: rulesOverride?.sorts !== undefined,
    busy: presentationActivity.interactionLocked,
    error: rulePublishError ?? personalPreference.error,
    onReset: resetEffectiveRules,
    onPublish: (scope) => void publishEffectiveRules(scope),
  });
  const publishEffectivePresentation = async () => {
    if (
      !databaseView ||
      !effectivePresentation ||
      !durableEffectivePresentation ||
      publishingPresentation
    )
      return;
    setPublishingPresentation(true);
    await runWithCleanup(
      async () => {
        const committed = await publishPersonalDatabaseView(
          databaseView,
          {
            layout: effectivePresentation.layout,
            presentation: effectivePresentation.presentation,
          },
          async () => ({
            ...(await personalPreference.flushPreferences()),
            presentationOverride: {},
          }),
        );
        runtime.setPresentationOverride(null);
        personalPreference.acceptPreferencesCommitted(committed);
      },
      {
        cleanup: () => {
          setPublishingPresentation(false);
        },
      },
    );
  };
  const publishConditionalColors = useCallback(
    async (conditionalColors: readonly DatabaseViewConditionalColorRule[]) => {
      if (!databaseView)
        throw new Error(
          getIntl().formatMessage({
            id: "workbench.workbenchDbViewPanel.viewNotLoaded",
            defaultMessage: "The Database View is not loaded",
          }),
        );
      await publishDatabaseView(databaseView, {
        presentation: { ...databaseView.query.view.config.presentation, conditionalColors },
      });
    },
    [databaseView],
  );
  const previewConditionalColors = useCallback(
    (rules: readonly DatabaseViewConditionalColorRule[] | null) => {
      setConditionalColorPreview(rules ? { viewId: String(databaseViewId), rules } : null);
    },
    [databaseViewId],
  );
  const openTaskSearch = useCallback((selectQuery = false) => {
    setTaskSearchOpen(true);
    window.requestAnimationFrame(() => {
      const input = taskSearchInputRef.current;
      input?.focus();
      if (selectQuery) input?.select();
    });
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsRouteStack(null);
    window.requestAnimationFrame(() => {
      settingsTriggerRef.current?.querySelector<HTMLElement>("button")?.focus();
    });
  }, []);

  const openSettingsForView = useCallback(
    (databaseId: string, viewId: string, route?: DatabaseSettingsRoute) => {
      const root: DatabaseSettingsRoute = {
        kind: "root",
        databaseId: parseDatabaseId(databaseId),
        viewId: parseDatabaseViewId(viewId),
      };
      setSettingsRouteStack(
        route && route.kind !== "root"
          ? pushDatabaseSettingsRoute(openDatabaseSettingsRoute(root), route)
          : openDatabaseSettingsRoute(root),
      );
    },
    [],
  );
  const openSettings = useCallback(
    (route?: DatabaseSettingsRoute) => {
      if (!databaseView) return;
      openSettingsForView(databaseView.databaseId, databaseView.databaseViewId, route);
    },
    [databaseView, openSettingsForView],
  );

  useEffect(() => {
    if (!databaseView) return;
    const nextOwner = {
      viewId: parseDatabaseViewId(databaseView.databaseViewId),
      dataSourceId: databaseView.dataSourceId,
    };
    const previousOwner = previousSettingsOwnerRef.current;
    previousSettingsOwnerRef.current = nextOwner;
    if (!previousOwner || !settingsRouteStack) return;
    setSettingsRouteStack(
      reconcileDatabaseSettingsRouteStack({
        stack: settingsRouteStack,
        databaseId: parseDatabaseId(databaseView.databaseId),
        previousViewId: previousOwner.viewId,
        nextViewId: nextOwner.viewId,
        previousDataSourceId: previousOwner.dataSourceId,
        nextDataSourceId: nextOwner.dataSourceId,
      }),
    );
  }, [databaseView, settingsRouteStack]);

  useEffect(() => {
    if (taskSearchOpenTick <= 0 || taskSearchOpenTick === lastHandledTaskSearchOpenTickRef.current)
      return;
    lastHandledTaskSearchOpenTickRef.current = taskSearchOpenTick;
    openTaskSearch(true);
  }, [openTaskSearch, taskSearchOpenTick]);

  useWorkbenchDatabaseViewPresentation(
    workbenchPresentation,
    databaseView && effectiveFilter && effectivePresentation && durableEffectivePresentation
      ? databaseView.databaseViewId
      : null,
  );
  const contentReady = Boolean(
    databaseView && effectiveFilter && effectivePresentation && durableEffectivePresentation,
  );
  useApplicationPending(isActivePanelTab && !contentReady && !runtime.error);
  const activeViews = settings.database?.views.filter((view) => view.lifecycle === "active") ?? [];
  const deleteTarget = activeViews.find((view) => view.viewId === deleteViewId);
  const activeView = activeViews.find((view) => view.viewId === databaseViewId);
  const tabDisplayMode = activeView
    ? (databaseViewTabs.displayModeByDatabaseId[activeView.databaseId] ?? "icon_and_text")
    : "icon_and_text";
  const selectTargetView = (view: DatabaseViewRecordV2): void => {
    if (view.viewId === databaseViewId) return;
    onSelectDatabaseView?.(view.viewId, view.name);
  };
  const openTargetViewSettings = (view: DatabaseViewRecordV2, focusName = false): void => {
    selectTargetView(view);
    openSettingsForView(view.databaseId, view.viewId);
    if (focusName) setViewNameFocusRequest((request) => request + 1);
  };
  const toolbarItems = activeViews.map((view): DbViewToolbarItem => ({
    id: view.viewId,
    label: viewLabel(view, intl),
    icon: databaseViewLayoutIcon(view.layout),
    active: view.viewId === databaseViewId,
    onSelect: () => selectTargetView(view),
    actionMenu: {
      viewId: view.viewId,
      viewName: viewLabel(view, intl),
      viewIcon: databaseViewLayoutIcon(view.layout),
      dataSourceName:
        settings.database?.dataSources.find((source) => source.dataSourceId === view.dataSourceId)
          ?.name ??
        intl.formatMessage({
          id: "workbench.workbenchDbViewPanel.dataSource",
          defaultMessage: "Data source",
        }),
      displayMode: tabDisplayMode,
      canDelete: activeViews.length > 1,
      onRename: () => openTargetViewSettings(view, true),
      onEdit: () => openTargetViewSettings(view),
      onOpenSource: () => {
        selectTargetView(view);
        const root: DatabaseSettingsRoute = {
          kind: "root",
          databaseId: view.databaseId,
          viewId: view.viewId,
        };
        setSettingsRouteStack(
          pushDatabaseSettingsRoute(openDatabaseSettingsRoute(root), {
            kind: "source_properties",
            dataSourceId: view.dataSourceId,
          }),
        );
      },
      onCopyLink: async () => {
        const copied = await writeTextToClipboard(
          writePortableMarkdown([
            {
              type: "databaseViewRef",
              props: { databaseViewId: view.viewId, displayHint: view.name },
              children: [],
            },
          ]).markdown,
        );
        if (copied)
          toast.success(
            getIntl().formatMessage({
              id: "workbench.workbenchDbViewPanel.linkCopied",
              defaultMessage: "Copied exact View link",
            }),
          );
        else
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.workbenchDbViewPanel.linkCopyFailed",
              defaultMessage: "Couldn’t copy the View link",
            }),
          );
      },
      onDuplicate: async () => {
        const viewId = parseDatabaseViewId(createUuidV7());
        const next = await settings.mutate({
          onError: toast.danger,
          buildOperations: (authority) => {
            const current = authority.database.views.find(
              (candidate) => candidate.lifecycle === "active" && candidate.viewId === view.viewId,
            );
            return current ? [duplicateDatabaseViewOperation({ view: current, viewId })] : [];
          },
        });
        const duplicate = next?.database.views.find((candidate) => candidate.viewId === viewId);
        if (!duplicate) return;
        onSelectDatabaseView?.(duplicate.viewId, duplicate.name);
        openSettingsForView(duplicate.databaseId, duplicate.viewId);
        setViewNameFocusRequest((request) => request + 1);
      },
      onRequestDelete: () => setDeleteViewId(view.viewId),
      onDisplayModeChange: (mode) => setDatabaseViewTabDisplayMode(view.databaseId, mode),
    },
  }));
  const activeViewActionMenu = toolbarItems.find((item) => item.active)?.actionMenu;
  const reorderViews = (movedViewId: string, orderedViewIds: readonly string[]): void => {
    void settings.mutate({
      onError: toast.danger,
      buildOperations: ({ database }) => {
        const operation = reorderDatabaseViewOperation(database.views, movedViewId, orderedViewIds);
        return operation ? [operation] : [];
      },
    });
  };
  const searchShortcutLabel =
    typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC")
      ? "⌘F"
      : "Ctrl+F";
  const pageActionPort: DatabaseViewPageActionPort = {
    ...(onOpenPageInNewChat ? { openInNewChat: onOpenPageInNewChat } : {}),
    ...(onOpenRelatedChat ? { openRelatedChat: onOpenRelatedChat } : {}),
    ...(onSendPageToChat ? { sendToChat: onSendPageToChat } : {}),
    currentChat,
    ...(databaseView
      ? {
          deletePage: ({ pageId }) =>
            deletePage({
              projectId,
              pageId,
              storeEpoch: databaseView.storeEpoch,
              clientSessionId: listClientSessionId,
            }),
        }
      : {}),
  };

  return (
    <>
      <DatabaseViewTabSurface
        toolbar={{
          items: toolbarItems,
          onReorderViews: reorderViews,
          destinationItems: activeView
            ? [
                {
                  id: "new-database-view",
                  label: intl.formatMessage({
                    id: "workbench.workbenchDbViewPanel.newView",
                    defaultMessage: "New view",
                  }),
                  icon: PlusIcon,
                  onSelect: () =>
                    openSettingsForView(activeView.databaseId, activeView.viewId, {
                      kind: "create_view",
                      databaseId: activeView.databaseId,
                      dataSourceId: activeView.dataSourceId,
                    }),
                },
                {
                  id: "primary-canvas",
                  label: intl.formatMessage({
                    id: "workbench.workbenchDbViewPanel.canvas",
                    defaultMessage: "Canvas",
                  }),
                  icon: CanvasIcon,
                  onSelect: () => {
                    void onOpenCanvasStage(projectId, primaryCanvasBlockId(projectId), "Canvas", {
                      targetPanelId: tab.panelId,
                      targetLeafId,
                    });
                  },
                },
              ]
            : [],
          activeSearchQuery: searchQuery,
          taskSearchOpen,
          searchShortcutLabel,
          taskSearchInputRef,
          onSearchQueryChange: (value) => setSearchQuery(projectId, value),
          onOpenTaskSearch: openTaskSearch,
          onCloseTaskSearch: () => setTaskSearchOpen(false),
          managementControl: activeView ? (
            <div ref={settingsTriggerRef}>
              <NodexIconButton
                icon={SlidersHorizontal}
                size="sm"
                active={settingsRouteStack !== null}
                ariaLabel={intl.formatMessage({
                  id: "workbench.workbenchDbViewPanel.settings",
                  defaultMessage: "Database settings",
                })}
                title={intl.formatMessage({
                  id: "workbench.workbenchDbViewPanel.settings",
                  defaultMessage: "Database settings",
                })}
                onClick={() =>
                  settingsRouteStack
                    ? closeSettings()
                    : openSettingsForView(activeView.databaseId, activeView.viewId)
                }
              />
            </div>
          ) : null,
          databaseViewControls: databaseView ? (
            <>
              <DatabaseViewRuleToolbarControls
                controller={rulesController}
                properties={databaseView.query.properties}
              />
              <NodexIconButton
                icon={SlidersHorizontal}
                size="sm"
                active={settingsRouteStack?.at(-1)?.kind === "view_display"}
                ariaLabel={intl.formatMessage({
                  id: "workbench.workbenchDbViewPanel.displayOptions",
                  defaultMessage: "Display options",
                })}
                title={intl.formatMessage({
                  id: "workbench.workbenchDbViewPanel.displayOptions",
                  defaultMessage: "Display options",
                })}
                onClick={() =>
                  openSettings({
                    kind: "view_display",
                    viewId: parseDatabaseViewId(databaseView.databaseViewId),
                  })
                }
              />
            </>
          ) : null,
        }}
      >
        {databaseView &&
        effectiveFilter &&
        effectivePresentation &&
        durableEffectivePresentation ? (
          <DatabaseViewTabContent
            workbenchContent={
              workbenchPresentation
                ? {
                    presentation: workbenchPresentation,
                    preferencesRevision: personalPreference.preferencesRevision,
                    preferencesPending:
                      personalPreference.loading ||
                      personalPreference.saving ||
                      publishingPresentation ||
                      personalPreference.error !== null ||
                      conditionalColorPreview !== null,
                    loading: runtime.loading,
                  }
                : undefined
            }
            model={databaseView}
            canonicalModel={runtime.canonicalDatabaseView ?? undefined}
            canonicalReadGeneration={runtime.canonicalReadGeneration}
            effectivePresentation={effectivePresentation}
            rowsPresentation={rowsPresentation}
            onRetryRows={runtime.error === null ? undefined : () => void runtime.refresh()}
            groupPagination={runtime.groupPagination}
            onLoadMoreGroup={runtime.loadMoreGroup}
            activeSearchQuery={searchQuery}
            rulesBar={
              <DatabaseViewRulesBar
                controller={rulesController}
                config={databaseView.query.view.config}
                properties={databaseView.query.properties}
                optionRegistries={ruleOptionRegistries.options}
                onRequestPropertyOptions={ruleOptionRegistries.requestOptions}
                routingContext={databaseView.routingContext}
              />
            }
            settingsRail={
              settingsRouteStack ? (
                <DatabaseSettingsRail
                  runtime={settings}
                  routeStack={settingsRouteStack}
                  model={databaseView}
                  effectivePresentation={effectivePresentation}
                  durablePresentation={durableEffectivePresentation}
                  viewNameFocusRequest={viewNameFocusRequest}
                  viewActionMenu={activeViewActionMenu}
                  presentationActivity={presentationActivity}
                  presentationError={personalPreference.error}
                  optionRegistries={ruleOptionRegistries.options}
                  onRequestPropertyOptions={ruleOptionRegistries.requestOptions}
                  onChangePresentation={updateEffectivePresentation}
                  onResetPresentation={() => void personalPreference.setPresentationOverride(null)}
                  onPublishPresentation={publishEffectivePresentation}
                  onPreviewConditionalColors={previewConditionalColors}
                  onPublishConditionalColors={publishConditionalColors}
                  onSelectView={(viewId, title) => onSelectDatabaseView?.(viewId, title)}
                  onPush={(route) =>
                    setSettingsRouteStack((current) =>
                      current ? pushDatabaseSettingsRoute(current, route) : current,
                    )
                  }
                  onReplace={(route) =>
                    setSettingsRouteStack((current) =>
                      current ? replaceDatabaseSettingsRoute(current, route) : current,
                    )
                  }
                  onBack={() =>
                    setSettingsRouteStack((current) => {
                      if (!current) return null;
                      const next = backDatabaseSettingsRoute(current);
                      if (next) return next;
                      window.requestAnimationFrame(() => {
                        settingsTriggerRef.current?.querySelector<HTMLElement>("button")?.focus();
                      });
                      return null;
                    })
                  }
                  onClose={closeSettings}
                />
              ) : null
            }
            onPrepareOpenPage={prefetchPageDetail}
            onOpenPage={(pageId, titleSnapshot, openMode) => {
              void onOpenPageTab(projectId, pageId, titleSnapshot, {
                placement: { kind: "adjacent-right", sourceSurfaceId: tab.id },
                openMode,
              });
            }}
            pageActionPort={pageActionPort}
            onCommitted={runtime.refreshCanonicalDatabaseView}
            keyboardSurface={{ surfaceId, presentationId: tab.id }}
            presentedPageIds={presentedPageIds}
            initialSelectedPageIds={selectedPageIds}
            onSelectedPageIdsChange={setSelectedPageIds}
            collapsedOccurrenceKeys={personalPreference.collapsedOccurrenceKeys}
            onOccurrenceDisclosureChange={(target, collapsed) => {
              void personalPreference.setOccurrenceDisclosure(target, collapsed);
            }}
            pageCreateSurfaceId={surfaceId}
            onRequestCreatePage={requestListPageCreate}
            mutationHistory={mutationHistory}
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-sm text-token-description-foreground">
            {runtime.error ??
              intl.formatMessage({
                id: "workbench.workbenchDbViewPanel.opening",
                defaultMessage: "Opening Database…",
              })}
          </div>
        )}
      </DatabaseViewTabSurface>
      {deleteTarget ? (
        <DatabaseViewDeleteConfirmationDialog
          viewName={viewLabel(deleteTarget, intl)}
          onClose={() => setDeleteViewId(null)}
          onConfirm={() => {
            const target = deleteTarget;
            setDeleteViewId(null);
            const remaining = activeViews.filter((view) => view.viewId !== target.viewId);
            // Core makes the first remaining View the default when the default goes.
            const next = remaining.find((view) => view.isDefault) ?? remaining[0];
            if (!next) return;
            if (target.viewId === databaseViewId) selectTargetView(next);
            void settings.mutate({
              onError: toast.danger,
              buildOperations: ({ database }) => {
                const current = database.views.find(
                  (view) => view.lifecycle === "active" && view.viewId === target.viewId,
                );
                return current
                  ? [
                      {
                        kind: "delete_view" as const,
                        databaseId: current.databaseId,
                        viewId: current.viewId,
                        expectedRevision: current.revision,
                      },
                    ]
                  : [];
              },
            });
          }}
        />
      ) : null}
    </>
  );
}
