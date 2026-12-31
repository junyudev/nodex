import { getIntl } from "@/lib/i18n";
import type { ProtocolAppInfo, ProtocolListMcpServerStatusResponse } from "../../../lib/types";
import {
  attachAutomaticApprovalReviewsToToolTargets,
  buildV2AgentActivityGroupBlock,
} from "./agent-activity-group";
import {
  buildThreadAgentActivityTargetAttribute,
  buildThreadAgentActivityUnitContexts,
  buildThreadAgentActivityUnits,
  filterThreadAgentActivityGroupBodyItems,
  isThreadClassifiableActivityItem,
  projectThreadIndexedAgentActivityItems,
  type ThreadClassifiableActivityItem,
} from "./agent-activity-v2";
import {
  demoteSettledThreadAgentActivitySingleton,
  isThreadAgentActivityItemInProgress,
  isThreadExplorationActivityItem,
} from "./agent-activity-v2-summary";
import {
  isThreadActivitySliceClosed,
  resolveThreadActivityGroupState,
  resolveThreadParentActivityPresentation,
} from "./thread-live-activity";
import type {
  ThreadAgentItemModel,
  ThreadAgentRenderUnit,
  ThreadAgentActivityUnit,
  ThreadLiveActivityPresentation,
  ThreadTranscriptBlockModel,
  ThreadWorkedForBlockModel,
} from "../thread-stage-types";

export interface ProjectThreadActivityPresentationInput {
  agentItems: readonly ThreadAgentItemModel[];
  assistantItem: ThreadTranscriptBlockModel | null;
  proposedPlanItem: ThreadTranscriptBlockModel | null;
  isLatestTurn: boolean;
  isTurnInProgress: boolean;
  isTurnCancelled: boolean;
  isBlocked: boolean;
  showSafetyBufferingUi: boolean;
  hasBlockingRequest: boolean;
  hasPendingGeneratedOutput: boolean;
  hasPostAssistantUnits: boolean;
  mcpApps?: readonly ProtocolAppInfo[];
  mcpServerStatuses?: ProtocolListMcpServerStatusResponse | null;
}

export interface ThreadActivityPresentation {
  units: ThreadAgentRenderUnit[];
  liveActivity: ThreadLiveActivityPresentation;
  isExploring: boolean;
}

function resolveThreadExplorationState(
  sourceItems: readonly ThreadClassifiableActivityItem[],
  input: Pick<ProjectThreadActivityPresentationInput, "isBlocked" | "isTurnInProgress">,
): boolean {
  let hasTrailingExploration = false;
  let trailingExplorationInProgress = false;
  for (const sourceItem of sourceItems) {
    if (isThreadExplorationActivityItem(sourceItem)) {
      hasTrailingExploration = true;
      trailingExplorationInProgress ||= isThreadAgentActivityItemInProgress({
        item: sourceItem,
        grouping: "groupable",
      });
      continue;
    }
    if (sourceItem.type === "reasoning" && hasTrailingExploration) continue;
    hasTrailingExploration = false;
    trailingExplorationInProgress = false;
  }
  return (
    input.isTurnInProgress &&
    !input.isBlocked &&
    hasTrailingExploration &&
    trailingExplorationInProgress
  );
}

function toTranscriptEntries(
  items: readonly { item: ThreadClassifiableActivityItem }[],
  errorMessage: string,
) {
  return items.map(({ item }) => {
    if (!("entry" in item)) throw new Error(errorMessage);
    return item;
  });
}

const entriesByBlock = new WeakMap<ThreadClassifiableActivityItem, ThreadAgentRenderUnit>();
function standalone(
  item: ThreadClassifiableActivityItem,
  key: string,
  unit: ThreadAgentActivityUnit<ThreadClassifiableActivityItem>,
): ThreadAgentRenderUnit {
  const cached = entriesByBlock.get(item);
  if (cached?.block.renderKey === key) return cached;
  const result: ThreadAgentRenderUnit = {
    kind: "entry",
    targetAttributes: buildThreadAgentActivityTargetAttribute(unit),
    block: { ...item, renderKey: key },
  };
  entriesByBlock.set(item, result);
  return result;
}

// A group's label and membership can change even when its first item stays put. Reuse
// only a settled summary with the same inputs, keeping the live tail independent.
const summaries = new WeakMap<
  ThreadClassifiableActivityItem,
  {
    readonly apps: ProjectThreadActivityPresentationInput["mcpApps"];
    readonly cancelled: boolean;
    readonly intl: ReturnType<typeof getIntl>;
    readonly unit: Extract<ThreadAgentRenderUnit, { kind: "agentActivityGroup" }>;
  }
>();

export function projectThreadActivityPresentation(
  input: ProjectThreadActivityPresentationInput,
): ThreadActivityPresentation {
  const workedForItems = input.agentItems.filter(
    (item): item is ThreadWorkedForBlockModel => item.type === "workedFor",
  );
  const activityItems = input.agentItems.filter((item) => item.type !== "workedFor");
  const attachedEntries = attachAutomaticApprovalReviewsToToolTargets([...activityItems]);
  const sourceItems = attachedEntries.map((entry): ThreadClassifiableActivityItem => {
    if ("entry" in entry && isThreadClassifiableActivityItem(entry)) return entry;
    throw new Error(`Unsupported agent activity item: ${entry.type}`);
  });
  const activityUnits = buildThreadAgentActivityUnits(
    projectThreadIndexedAgentActivityItems(sourceItems, {
      mcpServerStatuses: input.mcpServerStatuses ?? null,
    }),
  );
  const isExploring = resolveThreadExplorationState(sourceItems, input);
  const liveActivity = resolveThreadParentActivityPresentation({
    isLatestTurn: input.isLatestTurn,
    isTurnInProgress: input.isTurnInProgress,
    isBlocked: input.isBlocked,
    showSafetyBufferingUi: input.showSafetyBufferingUi,
    assistantItem: input.assistantItem,
    proposedPlanItem: input.proposedPlanItem,
    agentItems: input.agentItems,
    activityUnits,
    isExploring,
    hasBlockingRequest: input.hasBlockingRequest,
    hasPendingGeneratedOutput: input.hasPendingGeneratedOutput,
    hasPostAssistantUnits: input.hasPostAssistantUnits,
  });
  const unitContexts = buildThreadAgentActivityUnitContexts({
    slices: [
      {
        kind: "main",
        units: activityUnits,
        isActivitySliceClosed: isThreadActivitySliceClosed(liveActivity.mainSlice),
        isExploring,
      },
    ],
    isTurnInProgress: input.isTurnInProgress,
    isTurnCancelled: input.isTurnCancelled,
  });
  const projectedUnits = unitContexts.map((context): ThreadAgentRenderUnit => {
    const { unit, unitIndex } = context;
    if (unit.kind === "standalone") return standalone(unit.item.item, unit.key, unit);

    const state = resolveThreadActivityGroupState({
      unit,
      unitIndex,
      unitCount: activityUnits.length,
      parent: liveActivity,
      isTurnInProgress: input.isTurnInProgress,
      isExploring,
    });
    const renderUnit = demoteSettledThreadAgentActivitySingleton(unit, state);
    if (renderUnit.kind === "standalone")
      return standalone(renderUnit.item.item, renderUnit.key, unit);

    const seed = renderUnit.items[0].item;
    const cached = state.kind === "summary" ? summaries.get(seed) : undefined;
    const apps = renderUnit.items.some(({ item }) => item.type === "mcpToolCall")
      ? input.mcpApps
      : undefined;
    if (
      cached &&
      cached.apps === apps &&
      cached.cancelled === input.isTurnCancelled &&
      cached.intl === getIntl() &&
      cached.unit.block.renderKey === renderUnit.key &&
      cached.unit.block.entries.length === renderUnit.items.length &&
      renderUnit.items.every(({ item }, index) => cached.unit.block.entries[index] === item)
    )
      return cached.unit;

    const body = filterThreadAgentActivityGroupBodyItems(renderUnit.items, input.isTurnCancelled);
    const block = buildV2AgentActivityGroupBlock(
      toTranscriptEntries(renderUnit.items, "worked-for cannot be groupable in activity topology"),
      renderUnit.key,
      {
        bodyEntries: toTranscriptEntries(
          body.items,
          "worked-for cannot be visible in an activity group body",
        ),
        canExpand: body.canExpand,
        resolvedApps: input.mcpApps,
        state,
        thinkingFallbackMessage:
          liveActivity.fallback.owner === "group" ? liveActivity.fallback.message : null,
      },
    );
    const result = {
      kind: "agentActivityGroup" as const,
      targetAttributes: buildThreadAgentActivityTargetAttribute(unit),
      block,
    };
    if (state.kind === "summary")
      summaries.set(seed, {
        unit: result,
        apps,
        cancelled: input.isTurnCancelled,
        intl: getIntl(),
      });
    return result;
  });
  const workedForUnits: ThreadAgentRenderUnit[] = workedForItems.map((item) => ({
    kind: "entry",
    block: item,
  }));

  return {
    units: [...workedForUnits, ...projectedUnits],
    liveActivity,
    isExploring,
  };
}
