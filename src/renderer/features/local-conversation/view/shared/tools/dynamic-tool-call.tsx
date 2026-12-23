import { resolveDynamicToolFallbackLabel } from "../../../../../../shared/tool-activity/dynamic-tool-label";
import { useFileReferenceRouter } from "@/lib/file-reference-router";
import { ExplorationReadLink } from "./exploration-read-link";
import { toolExploration } from "../../../../../../shared/tool-activity/tool-exploration";
import { useIntl, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import {
  createCodexThreadHandoffOperationId,
  codexThreadHandoffStepLabelMessage,
  type CodexAppHandoffOperation,
  type CodexAppHandoffStep,
} from "../../../../../../shared/codex-thread-handoff";
import { useThreadHandoffOperation } from "../../../../../lib/thread-handoff-runtime";
import { useEffect, useState, type ReactNode } from "react";
import { Circle } from "@/components/shared/icons/generic-icons";
import type { CodexDynamicToolCallView } from "../../../../../lib/types";
import { cn } from "../../../../../lib/utils";
import { resolveNodexToolActivity } from "../../../../../../shared/tool-activity/nodex-tool-activity";
import { CodexShimmerText } from "../codex-shimmer-text";
import { buildDynamicToolAuthoredPanels } from "../../../projection/tool-metadata/dynamic-tool-fallback-details";
import { DynamicToolDetails } from "./dynamic-tool-details";
import { inspectDynamicToolCall, ToolCallInspector } from "./tool-call-inspector";
import type { ToolComponentProps } from "./get-tool-component";
import { AutomationUpdatePage } from "./automation-update-page";
import { ThreadActivityDisclosure, ThreadRichActivityHeader } from "./tool-primitives";
import { NodexToolActivityRow, NodexToolActivitySentence } from "./nodex-tool-activity-row";
import {
  ToolActivityIcon,
  resolveDynamicToolFallbackIcon,
  resolveNodexToolActivityIcon,
  semanticToolIcon,
} from "./tool-call-icons";
import {
  ActivitySpinnerIcon,
  AppActivityIcon,
  DeniedCircleIcon,
  SuccessCircleIcon,
} from "@/components/shared/icons";
import {
  type CodexAppHandoffStatus,
  getDynamicToolRegistryEntry,
  parseCodexAppHandoffArguments,
  parseCodexAppHandoffResult,
  parseChromeTabContextTabId,
  parseCodexAppCreateThreadResult,
  resolveCodexAppHandoffRenderState,
  resolveAutomationUpdateRenderState,
  resolveDynamicToolRegistryLabel,
  type DynamicToolRegistryEntry,
} from "./dynamic-tool-call-utils";
import { NO_STEP_IMAGES, StepImageStrip } from "../step-images";

function AutomationUpdateToolCall({
  call,
  onOpenSummaryAutomation,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  onOpenSummaryAutomation?: ToolComponentProps["onOpenSummaryAutomation"];
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  const state = resolveAutomationUpdateRenderState(call, intl);
  const label = resolveDynamicToolRegistryLabel(call, true, intl);
  const icon = (
    <ToolActivityIcon
      descriptor={semanticToolIcon("plugin")}
      className="icon-xs shrink-0 text-token-text-secondary"
    />
  );

  if (!label) return null;

  if (!state || variant !== "row" || !call.completed || call.success === false) {
    return (
      <DynamicToolRegistryLabelRow
        active={!call.completed}
        icon={variant === "summary-text" ? null : icon}
        label={label}
        variant={variant}
      />
    );
  }

  return (
    <AutomationUpdatePage initialState={state} onOpenSummaryAutomation={onOpenSummaryAutomation} />
  );
}

type DynamicToolCallRenderVariant = "row" | "summary" | "summary-text";

type HandoffProgressStepStatus = "done" | "failed" | "pending" | "running";

function getThreadNavigationTarget(call: CodexDynamicToolCallView): string | null {
  if (call.tool !== "read_thread" && call.tool !== "send_message_to_thread") return null;
  if (
    typeof call.arguments !== "object" ||
    call.arguments === null ||
    Array.isArray(call.arguments)
  )
    return null;
  const threadId = (call.arguments as Record<string, unknown>).threadId;
  return typeof threadId === "string" && threadId.trim().length > 0 ? threadId.trim() : null;
}

function DynamicToolRegistryLabelRow({
  active,
  className,
  icon,
  label,
  onClick,
  variant,
}: {
  active: boolean;
  className?: string;
  icon: ReactNode;
  label: ReactNode;
  onClick?: () => void;
  variant: DynamicToolCallRenderVariant;
}) {
  const isClickableRow = variant === "row" && onClick !== undefined;
  const summary = (
    <CodexShimmerText
      active={active}
      className={cn(
        variant !== "summary-text" && "min-w-0 truncate",
        isClickableRow && "group-hover:!text-token-foreground",
      )}
    >
      {label}
    </CodexShimmerText>
  );

  if (variant === "row") {
    return (
      <ThreadRichActivityHeader
        className={className}
        icon={icon}
        summary={
          isClickableRow ? (
            <button
              type="button"
              className="group max-w-full cursor-interaction rounded-md text-left focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none"
              onClick={onClick}
            >
              {summary}
            </button>
          ) : (
            summary
          )
        }
      />
    );
  }

  const content = (
    <>
      {variant === "summary-text" ? null : icon}
      {summary}
    </>
  );
  const rowClassName = cn(
    "text-size-chat min-w-0 items-center",
    variant === "summary-text" ? "inline" : "inline-flex gap-1.5",
    "text-token-conversation-summary-trailing group-hover/activity-header:text-token-foreground",
    className,
  );

  return <span className={rowClassName}>{content}</span>;
}

function resolveHandoffProgressStepStatus(
  status: CodexAppHandoffStatus,
): HandoffProgressStepStatus {
  if (status === "running") return "running";
  if (status === "success" || status === "warning") return "done";
  if (status === "error") return "failed";
  return "pending";
}

function HandoffProgressStepIcon({ status }: { status: HandoffProgressStepStatus }) {
  const className = "icon-xs";
  const icon = (() => {
    switch (status) {
      case "done":
        return <SuccessCircleIcon className={className} />;
      case "failed":
        return <DeniedCircleIcon className={cn(className, "text-token-editor-error-foreground")} />;
      case "running":
        return <ActivitySpinnerIcon className={className} />;
      case "pending":
        return <Circle className={className} />;
    }
  })();

  return (
    <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center">
      {icon}
    </span>
  );
}

function HandoffProgressStepRow({
  step,
  operation,
}: {
  step: CodexAppHandoffStep;
  operation: CodexAppHandoffOperation;
}) {
  const intl = useIntl();
  const label = codexThreadHandoffStepLabelMessage(step.id, operation);
  const message: MessageDescriptor | undefined = label?.message;
  const status = resolveHandoffProgressStepStatus(step.status);
  return (
    <div
      className={cn(
        "flex items-center gap-2",
        status === "failed" ? "text-danger" : status === "pending" ? "text-tertiary" : "text-info",
      )}
    >
      <HandoffProgressStepIcon status={status} />
      <div className="text-size-chat">
        <span className="sr-only">
          {status === "running"
            ? intl.formatMessage({
                id: "conversation.dynamicToolCall.inProgress",
                defaultMessage: "In progress: ",
              })
            : status === "done"
              ? intl.formatMessage({
                  id: "conversation.dynamicToolCall.completed",
                  defaultMessage: "Completed: ",
                })
              : status === "failed"
                ? intl.formatMessage({
                    id: "conversation.dynamicToolCall.failed",
                    defaultMessage: "Failed: ",
                  })
                : intl.formatMessage({
                    id: "conversation.dynamicToolCall.pending",
                    defaultMessage: "Pending: ",
                  })}
        </span>
        {message ? intl.formatMessage(message, label?.values) : step.label}
      </div>
    </div>
  );
}

function CodexAppHandoffToolCall({
  call,
  currentThreadId,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  currentThreadId: string | null;
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  const args = parseCodexAppHandoffArguments(call);
  const result = call.completed && call.success === true ? parseCodexAppHandoffResult(call) : null;
  const operation = useThreadHandoffOperation(
    args && currentThreadId
      ? {
          operationId:
            result?.operationId ??
            createCodexThreadHandoffOperationId(currentThreadId, call.callId),
          requestThreadId: currentThreadId,
          targetThreadId: args.threadId,
          destinationHostId: args.destinationHostId,
        }
      : null,
  );
  if (!args) return null;
  const state = resolveCodexAppHandoffRenderState(call, operation, intl);
  return <HandoffActivity state={state} operation={operation} variant={variant} />;
}

export function HandoffActivity({
  state,
  operation,
  variant = "row",
}: {
  state: { active: boolean; label: string; activityStatus: "running" | "completed" | "failed" };
  operation: CodexAppHandoffOperation | null;
  variant?: DynamicToolCallRenderVariant;
}) {
  const icon = (
    <AppActivityIcon className="icon-xs shrink-0 text-token-conversation-body" aria-hidden />
  );

  if (variant !== "row") {
    return (
      <DynamicToolRegistryLabelRow
        active={state.active}
        icon={variant === "summary-text" ? null : icon}
        label={state.label}
        variant={variant}
      />
    );
  }

  const summary = (
    <CodexShimmerText active={state.active} className="min-w-0 truncate">
      {state.label}
    </CodexShimmerText>
  );

  return (
    <ThreadActivityDisclosure
      autoExpandWhileRunning
      indentContent={false}
      icon={icon}
      status={state.activityStatus}
      summary={summary}
    >
      {operation?.steps.map((step) => (
        <HandoffProgressStepRow key={step.id} step={step} operation={operation} />
      ))}
    </ThreadActivityDisclosure>
  );
}

function CodexAppThreadToolCall({
  call,
  currentThreadId,
  isLeadingSummaryPart = true,
  onOpenThread,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  currentThreadId: string | null;
  isLeadingSummaryPart?: boolean;
  onOpenThread?: ToolComponentProps["onOpenThread"];
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  if (call.tool === "handoff_thread") {
    return (
      <CodexAppHandoffToolCall currentThreadId={currentThreadId} call={call} variant={variant} />
    );
  }

  const label = resolveDynamicToolRegistryLabel(call, isLeadingSummaryPart, intl);
  if (!label) return null;
  const createdTarget = variant === "row" ? parseCodexAppCreateThreadResult(call) : null;
  const codexTarget = createdTarget?.kind === "chatgpt" ? null : createdTarget;
  const existingTarget =
    variant === "row" && call.tool !== "create_thread" ? getThreadNavigationTarget(call) : null;
  const navigationThreadId =
    codexTarget !== null
      ? "threadId" in codexTarget
        ? codexTarget.threadId
        : codexTarget.clientThreadId
      : existingTarget;
  const isNavigableRow = navigationThreadId !== null;
  const iconClassName = cn(
    "icon-xs shrink-0 text-token-conversation-body",
    isNavigableRow && "group-hover:!text-token-foreground",
  );

  return (
    <DynamicToolRegistryLabelRow
      active={!call.completed}
      icon={
        variant === "summary-text" ? null : (
          <AppActivityIcon className={iconClassName} aria-hidden />
        )
      }
      label={label}
      onClick={
        navigationThreadId && onOpenThread
          ? () => {
              void onOpenThread(
                navigationThreadId,
                codexTarget ? { createdTarget: codexTarget } : undefined,
              );
            }
          : undefined
      }
      variant={variant}
    />
  );
}

function SettingsToolCall({
  call,
  isLeadingSummaryPart = true,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  isLeadingSummaryPart?: boolean;
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  const label = resolveDynamicToolRegistryLabel(call, isLeadingSummaryPart, intl);
  if (!label) return null;

  return (
    <DynamicToolRegistryLabelRow
      active={!call.completed}
      icon={
        variant === "summary-text" ? null : (
          <ToolActivityIcon
            descriptor={semanticToolIcon("settings")}
            className="icon-xs shrink-0 text-token-conversation-body"
          />
        )
      }
      label={label}
      variant={variant}
    />
  );
}

/** A Nodex call inside a collapsed group's summary; its own row owns links and details. */
function NodexToolActivitySummary({
  call,
  isLeadingSummaryPart,
  variant,
}: {
  call: CodexDynamicToolCallView;
  isLeadingSummaryPart: boolean;
  variant: DynamicToolCallRenderVariant;
}) {
  const activity = resolveNodexToolActivity(useIntl(), call);
  if (!activity) return null;
  return (
    <DynamicToolRegistryLabelRow
      active={!call.completed}
      icon={
        variant === "summary-text" ? null : (
          <ToolActivityIcon
            descriptor={resolveNodexToolActivityIcon(activity.icon)}
            className="icon-xs shrink-0 text-token-conversation-body"
          />
        )
      }
      label={<NodexToolActivitySentence activity={activity} following={!isLeadingSummaryPart} />}
      variant={variant}
    />
  );
}

interface ChromeTabMetadata {
  faviconUrl: string | null;
  title: string | null;
}

type ChromeRuntimeApi = {
  getURL?: (path: string) => string;
};

type ChromeTabsApi = {
  get?: (tabId: number) => Promise<{
    favIconUrl?: string | null;
    pendingUrl?: string | null;
    title?: string | null;
    url?: string | null;
  }>;
};

type ChromeExtensionApi = {
  runtime?: ChromeRuntimeApi | null;
  tabs?: ChromeTabsApi | null;
};

function getChromeExtensionApi(): ChromeExtensionApi | null {
  const value = (globalThis as typeof globalThis & { chrome?: unknown }).chrome;
  if (typeof value !== "object" || value === null) return null;
  return value as ChromeExtensionApi;
}

function resolveChromeFaviconUrl(
  tab: Awaited<ReturnType<NonNullable<ChromeTabsApi["get"]>>>,
  runtime: ChromeRuntimeApi | null | undefined,
): string | null {
  const favicon = tab.favIconUrl?.trim();
  if (!favicon) return null;
  const pageUrl = (tab.url ?? tab.pendingUrl ?? "").trim();
  if (!pageUrl || !runtime?.getURL) return favicon;

  try {
    const url = new URL(runtime.getURL("/_favicon/"));
    url.searchParams.set("pageUrl", pageUrl);
    url.searchParams.set("size", "32");
    return url.toString();
  } catch {
    return favicon;
  }
}

function useChromeTabMetadata(tabId: number | null, enabled: boolean): ChromeTabMetadata | null {
  const [metadata, setMetadata] = useState<ChromeTabMetadata | null>(null);

  useEffect(() => {
    if (!enabled || tabId === null) return;
    const chromeApi = getChromeExtensionApi();
    const getTab = chromeApi?.tabs?.get;
    if (!getTab) return;

    let cancelled = false;
    void getTab(tabId)
      .then((tab) => {
        if (cancelled) return;
        const title = tab.title?.trim() || null;
        setMetadata({
          faviconUrl: resolveChromeFaviconUrl(tab, chromeApi.runtime),
          title,
        });
      })
      .catch(() => {
        if (!cancelled) setMetadata(null);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, tabId]);

  return metadata;
}

function ChromeTabContextToolCall({
  call,
  isLeadingSummaryPart = true,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  isLeadingSummaryPart?: boolean;
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  const tabId = parseChromeTabContextTabId(call);
  const metadata = useChromeTabMetadata(tabId, tabId !== null && !call.completed);
  if (tabId === null) return null;

  const baseLabel = resolveDynamicToolRegistryLabel(call, isLeadingSummaryPart, intl);
  if (!baseLabel) return null;
  const label = metadata?.title
    ? call.completed
      ? intl.formatMessage(
          {
            id: "conversation.dynamicToolCall.read",
            defaultMessage: '{leading, select, yes {Read} other {read}} "{title}"',
          },
          { leading: isLeadingSummaryPart ? "yes" : "no", title: metadata.title },
        )
      : intl.formatMessage(
          { id: "conversation.dynamicToolCall.reading", defaultMessage: 'Reading "{title}"' },
          { title: metadata.title },
        )
    : baseLabel;

  return (
    <DynamicToolRegistryLabelRow
      active={!call.completed}
      icon={
        variant !== "summary-text" && metadata?.faviconUrl ? (
          <img
            alt=""
            className="icon-xs shrink-0 text-token-input-placeholder-foreground"
            src={metadata.faviconUrl}
          />
        ) : null
      }
      label={label}
      variant={variant}
    />
  );
}

function renderRegisteredDynamicToolCall({
  intl,
  call,
  isLeadingSummaryPart = true,
  entry,
  currentThreadId,
  onOpenSummaryAutomation,
  onOpenThread,
  variant,
}: {
  call: CodexDynamicToolCallView;
  isLeadingSummaryPart?: boolean;
  intl: IntlShape;
  entry: DynamicToolRegistryEntry;
  currentThreadId?: string | null;
  onOpenSummaryAutomation?: ToolComponentProps["onOpenSummaryAutomation"];
  onOpenThread?: ToolComponentProps["onOpenThread"];
  variant: DynamicToolCallRenderVariant;
}) {
  switch (entry.rendererKind) {
    case "automationUpdate":
      if (!resolveDynamicToolRegistryLabel(call, true, intl)) return null;
      return (
        <AutomationUpdateToolCall
          call={call}
          onOpenSummaryAutomation={onOpenSummaryAutomation}
          variant={variant}
        />
      );
    case "chromeTabContext":
      if (parseChromeTabContextTabId(call) === null) return null;
      return (
        <ChromeTabContextToolCall
          isLeadingSummaryPart={isLeadingSummaryPart}
          call={call}
          variant={variant}
        />
      );
    case "codexAppThread":
      if (!resolveDynamicToolRegistryLabel(call, true, intl)) return null;
      return (
        <CodexAppThreadToolCall
          isLeadingSummaryPart={isLeadingSummaryPart}
          call={call}
          currentThreadId={currentThreadId ?? null}
          onOpenThread={onOpenThread}
          variant={variant}
        />
      );
    case "nodexApp":
      return (
        <NodexToolActivitySummary
          call={call}
          isLeadingSummaryPart={isLeadingSummaryPart}
          variant={variant}
        />
      );
    case "settings":
      if (!resolveDynamicToolRegistryLabel(call, true, intl)) return null;
      return (
        <SettingsToolCall
          isLeadingSummaryPart={isLeadingSummaryPart}
          call={call}
          variant={variant}
        />
      );
  }
}

function useWorkspaceToolCall(call: CodexDynamicToolCallView) {
  const { workspaceRoot } = useFileReferenceRouter();
  return call.cwd || !workspaceRoot ? call : { ...call, cwd: workspaceRoot };
}

function DynamicToolFallbackLabel({
  call: source,
  variant = "row",
}: {
  call: CodexDynamicToolCallView;
  variant?: DynamicToolCallRenderVariant;
}) {
  const intl = useIntl();
  const call = useWorkspaceToolCall(source);
  const showIcon = variant !== "summary-text";
  const action = toolExploration(call);
  const label =
    action?.type === "read" && call.completed && call.success !== false ? (
      <ExplorationReadLink path={action.path} name={action.name} cwd={call.cwd} />
    ) : (
      resolveDynamicToolFallbackLabel(intl, call)
    );
  const content = (
    <span
      className={cn(
        "text-size-chat text-token-conversation-summary-trailing",
        variant === "row"
          ? "group-hover:text-token-foreground"
          : "group-hover/activity-header:text-token-foreground",
        showIcon && "flex min-w-0 items-center gap-2",
      )}
    >
      {showIcon ? <ToolActivityIcon descriptor={resolveDynamicToolFallbackIcon(call)} /> : null}
      <CodexShimmerText active={!call.completed} className={cn(showIcon && "min-w-0 truncate")}>
        {label}
      </CodexShimmerText>
    </span>
  );

  if (variant !== "row") return content;

  return (
    <ThreadRichActivityHeader
      icon={<ToolActivityIcon descriptor={resolveDynamicToolFallbackIcon(call)} />}
      summary={<DynamicToolFallbackLabel call={call} variant="summary-text" />}
    />
  );
}

function DynamicToolFallbackRow({ item }: ToolComponentProps) {
  const intl = useIntl();
  const call = useWorkspaceToolCall(item.dynamicToolCall!);
  return (
    <ThreadActivityDisclosure
      // Pictures show on the row itself; it opens for what else the call wrote or returned.
      canExpand={
        call.outputOmitted === true ||
        (call.contentItems ?? []).some((content) => content.type !== "inputImage") ||
        buildDynamicToolAuthoredPanels(call).length > 0
      }
      icon={<ToolActivityIcon descriptor={resolveDynamicToolFallbackIcon(call)} />}
      media={<StepImageStrip images={item.stepImages ?? NO_STEP_IMAGES} />}
      inspector={
        <ToolCallInspector
          item={item}
          outputOmitted={call.outputOmitted}
          title={resolveDynamicToolFallbackLabel(intl, call)}
          inspect={() => inspectDynamicToolCall(call, item.rawItem)}
        />
      }
      summary={<DynamicToolFallbackLabel call={call} variant="summary-text" />}
      status={!call.completed ? "running" : call.success === false ? "failed" : "completed"}
    >
      {(expanded) => (expanded ? <DynamicToolDetails item={item} /> : null)}
    </ThreadActivityDisclosure>
  );
}

export function DynamicToolCallSummary({
  call,
  isLeadingSummaryPart = true,
  variant = "summary",
}: {
  call: CodexDynamicToolCallView;
  isLeadingSummaryPart?: boolean;
  variant?: Exclude<DynamicToolCallRenderVariant, "row">;
}) {
  const intl = useIntl();
  const entry = getDynamicToolRegistryEntry(call);
  if (entry) {
    const rendered = renderRegisteredDynamicToolCall({
      intl,
      call,
      isLeadingSummaryPart,
      entry,
      currentThreadId: null,
      variant,
    });
    if (rendered) return rendered;
  }

  return <DynamicToolFallbackLabel call={call} variant={variant} />;
}

export function DynamicToolCall({
  item,
  onOpenSummaryAutomation,
  onOpenThread,
}: ToolComponentProps) {
  const intl = useIntl();
  const call = item.dynamicToolCall ?? null;

  if (!call) return null;

  const entry = getDynamicToolRegistryEntry(call);
  if (entry?.rendererKind === "nodexApp")
    return <NodexToolActivityRow item={item} onOpenThread={onOpenThread} />;

  let content: ReactNode = null;
  if (entry) {
    content = renderRegisteredDynamicToolCall({
      intl,
      call,
      entry,
      currentThreadId: item.threadId,
      onOpenSummaryAutomation,
      onOpenThread,
      variant: "row",
    });
  }

  return content ?? <DynamicToolFallbackRow item={item} />;
}
