import { returnWorkbenchFocus } from "@/lib/workbench-focus-landing";
import { FormattedMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ActivitySpinnerIcon,
  CheckmarkIcon,
  SearchIcon,
  TitlebarNewChatIcon,
} from "@/components/shared/icons";
import { ChatWaitingIcon } from "@/components/shared/chat-waiting-icon";
import { CircleAlert } from "@/components/shared/icons/generic-icons";
import { NodexDropdownButtonTrigger } from "@/components/ui/dropdown";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import {
  resolveProjectAgentDockLiveIndicator,
  type ProjectAgentDockChatIndicator,
  type ProjectAgentDockModel,
  type ProjectAgentDockTargetRow,
} from "@/lib/project-agent-dock-model";
import {
  useAgentRuntimeSessionActivity,
  useSideChatWorking,
  type AgentRuntimeActivityStore,
} from "@/lib/agent-runtime-session-activity";
import {
  chatLiveIndicator,
  runtimeSessionLiveIndicator,
  sessionLiveIndicatorLabel,
} from "@/lib/session-execution";
import { cn } from "@/lib/utils";

export interface ProjectAgentDockTargetSelectorProps {
  readonly model: ProjectAgentDockModel;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (row: ProjectAgentDockTargetRow) => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  /** Live Session activity; tests inject an isolated store. */
  readonly activityStore?: AgentRuntimeActivityStore;
}

function indicatorLabel(intl: IntlShape, indicator: ProjectAgentDockChatIndicator): string | null {
  if (indicator === "running") return sessionLiveIndicatorLabel("running", intl);
  if (indicator === "background") return sessionLiveIndicatorLabel("background", intl);
  if (indicator === "unread")
    return intl.formatMessage({
      id: "workbench.projectAgentDockTargetSelector.unread",
      defaultMessage: "Unread",
    });
  if (indicator === "approval") return sessionLiveIndicatorLabel("approval", intl);
  if (indicator === "waiting") return sessionLiveIndicatorLabel("waiting", intl);
  if (indicator === "error")
    return intl.formatMessage({
      id: "workbench.projectAgentDockTargetSelector.error",
      defaultMessage: "Error",
    });
  return null;
}

/** Each row subscribes only to its own Session's activity. */
function useLiveIndicator(
  row: ProjectAgentDockTargetRow,
  store: AgentRuntimeActivityStore | undefined,
): ProjectAgentDockChatIndicator {
  const activity = useAgentRuntimeSessionActivity(row.runtimeSessionId, store);
  const sideChatWorking = useSideChatWorking(row.runtimeSessionId, store);
  return resolveProjectAgentDockLiveIndicator(
    row,
    chatLiveIndicator(runtimeSessionLiveIndicator(activity), sideChatWorking),
  );
}

function targetRowAccessibleLabel(
  intl: IntlShape,
  row: ProjectAgentDockTargetRow,
  indicator: ProjectAgentDockChatIndicator,
): string {
  const status = row.kind === "session" ? indicatorLabel(intl, indicator) : null;
  return [status, row.label, row.preview]
    .filter((value): value is string => Boolean(value))
    .join(", ");
}

function ProjectAgentDockChatIndicatorView({
  indicator,
}: {
  readonly indicator: ProjectAgentDockChatIndicator;
}) {
  const intl = useIntl();
  const label = indicatorLabel(intl, indicator);

  return (
    <span
      className="flex size-3.5 shrink-0 items-center justify-center"
      data-project-agent-dock-chat-indicator={indicator}
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
    >
      {indicator === "running" || indicator === "background" ? (
        <ActivitySpinnerIcon
          className={cn(
            "icon-2xs shrink-0",
            indicator === "background" && "text-token-description-foreground opacity-70",
          )}
          animationDurationMs={indicator === "background" ? 5_000 : 2_000}
        />
      ) : indicator === "waiting" || indicator === "approval" ? (
        <ChatWaitingIcon className="icon-2xs" />
      ) : indicator === "error" ? (
        <CircleAlert className="icon-2xs shrink-0 text-token-error-foreground" aria-hidden />
      ) : (
        <span
          className={cn(
            "size-1.5 rounded-full",
            indicator === "unread"
              ? "bg-token-charts-blue"
              : "bg-current text-token-description-foreground",
          )}
          aria-hidden="true"
        />
      )}
    </span>
  );
}

function ProjectAgentDockTargetOption({
  row,
  optionId,
  active,
  activityStore,
  onActivate,
  onAccept,
}: {
  readonly row: ProjectAgentDockTargetRow;
  readonly optionId: string;
  readonly active: boolean;
  readonly activityStore: AgentRuntimeActivityStore | undefined;
  readonly onActivate: () => void;
  readonly onAccept: () => void;
}) {
  const intl = useIntl();
  const indicator = useLiveIndicator(row, activityStore);
  return (
    <button
      id={optionId}
      type="button"
      role="option"
      aria-label={targetRowAccessibleLabel(intl, row, indicator)}
      aria-selected={row.selected}
      className={cn(
        "flex min-h-8 w-full cursor-interaction items-center gap-2 rounded-lg px-2 py-1 text-left",
        active && "bg-token-foreground/5",
      )}
      onPointerMove={onActivate}
      onClick={onAccept}
    >
      {row.kind === "new" ? (
        <TitlebarNewChatIcon className="size-3.5 shrink-0 text-token-description-foreground" />
      ) : (
        <ProjectAgentDockChatIndicatorView indicator={indicator} />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center">
          <span className="min-w-0 flex-1 truncate text-sm text-token-foreground">{row.label}</span>
        </span>
        {row.preview ? (
          <span className="block truncate text-xs text-token-description-foreground">
            {row.preview}
          </span>
        ) : null}
      </span>
      <CheckmarkIcon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", row.selected ? "opacity-100" : "opacity-0")}
      />
    </button>
  );
}

export function ProjectAgentDockTargetSelector({
  model,
  query,
  onQueryChange,
  onSelect,
  onLoadMore,
  onRetry,
  activityStore,
}: ProjectAgentDockTargetSelectorProps) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const activeRow = model.rows[activeIndex] ?? model.rows[0] ?? null;
  const activeDescendantId = activeRow ? `${listboxId}-option-${activeIndex}` : undefined;
  const triggerIndicator = useLiveIndicator(model.trigger, activityStore);
  const triggerIndicatorLabel =
    model.trigger.kind === "session" ? indicatorLabel(intl, triggerIndicator) : null;

  const [selectionInput, setSelectionInput] = useState({ open, rows: model.rows });
  if (selectionInput.open !== open || selectionInput.rows !== model.rows) {
    setSelectionInput({ open, rows: model.rows });
    if (open) {
      const selectedIndex = model.rows.findIndex((row) => row.selected);
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    }
  }

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const closeAndRestoreFocus = () => {
    setOpen(false);
    returnWorkbenchFocus(triggerRef.current);
  };

  const accept = (row: ProjectAgentDockTargetRow | null) => {
    if (!row) return;
    onSelect(row);
    onQueryChange("");
    if (row.selected) closeAndRestoreFocus();
    else setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((current) => {
        if (model.rows.length === 0) return 0;
        return (current + delta + model.rows.length) % model.rows.length;
      });
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : Math.max(0, model.rows.length - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      accept(activeRow);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestoreFocus();
    }
  };

  return (
    <NodexPopover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) onQueryChange("");
      }}
    >
      <NodexPopoverTrigger>
        <NodexDropdownButtonTrigger
          ref={triggerRef}
          aria-label={intl.formatMessage(
            {
              id: "workbench.projectAgentDockTargetSelector.connectedChat",
              defaultMessage: "Connected chat: {label}{indicator}",
            },
            {
              label: model.trigger.label,
              indicator: triggerIndicatorLabel
                ? intl.formatMessage(
                    {
                      id: "workbench.projectAgentDockTargetSelector.indicatorSuffix",
                      defaultMessage: ", {indicator}",
                    },
                    { indicator: triggerIndicatorLabel },
                  )
                : "",
            },
          )}
          size="sm"
          shape="pill"
          chrome="transparent"
          muted
          className="group/agent-target max-w-72 px-1.5 text-token-text-tertiary hover:text-token-foreground"
        >
          {model.trigger.kind === "new" ? (
            <TitlebarNewChatIcon className="size-3.5 shrink-0 text-token-description-foreground" />
          ) : (
            <ProjectAgentDockChatIndicatorView indicator={triggerIndicator} />
          )}
          <span className="min-w-0 truncate font-normal">{model.trigger.label}</span>
        </NodexDropdownButtonTrigger>
      </NodexPopoverTrigger>
      <NodexPopoverContent
        align="start"
        side="top"
        sideOffset={6}
        data-workbench-focus-overlay
        className="w-[320px] max-w-[calc(100vw-24px)] overflow-hidden p-1"
        initialFocus={false}
        finalFocus={false}
      >
        <div className="flex h-8 items-center gap-1.5 px-1.5">
          <SearchIcon
            className="size-3.5 shrink-0 text-token-description-foreground"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={intl.formatMessage({
              id: "workbench.projectAgentDockTargetSelector.chooseConnectedChat",
              defaultMessage: "Choose connected chat",
            })}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-expanded="true"
            aria-activedescendant={activeDescendantId}
            value={query}
            placeholder={intl.formatMessage({
              id: "workbench.projectAgentDockTargetSelector.findChat",
              defaultMessage: "Find a chat",
            })}
            className="h-7 min-w-0 flex-1 bg-transparent px-1 text-sm text-token-foreground outline-none placeholder:text-token-description-foreground"
            onChange={(event) => {
              onQueryChange(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div
          id={listboxId}
          role="listbox"
          aria-label={intl.formatMessage({
            id: "workbench.projectAgentDockTargetSelector.projectChats",
            defaultMessage: "Project chats",
          })}
          className="notion-scroller vertical max-h-72 overflow-y-auto py-0.5"
        >
          {model.rows.map((row, index) => (
            <ProjectAgentDockTargetOption
              key={row.id}
              row={row}
              optionId={`${listboxId}-option-${index}`}
              active={index === activeIndex}
              activityStore={activityStore}
              onActivate={() => setActiveIndex(index)}
              onAccept={() => accept(row)}
            />
          ))}
          {model.collectionMessage ? (
            <div className="flex min-h-8 items-center justify-between gap-2 px-2 text-xs text-token-description-foreground">
              <span className="truncate">{model.collectionMessage}</span>
              {model.collectionMessage !== "Loading chats…" ? (
                <button
                  type="button"
                  className="shrink-0 cursor-interaction rounded-md px-1.5 py-1 text-token-foreground hover:bg-token-foreground/5"
                  onClick={onRetry}
                >
                  <FormattedMessage
                    id="workbench.projectAgentDockTargetSelector.retry"
                    defaultMessage={"Retry"}
                  />
                </button>
              ) : null}
            </div>
          ) : null}
          {model.hasMore ? (
            <button
              type="button"
              className="flex h-8 w-full cursor-interaction items-center rounded-lg px-2 text-xs text-token-description-foreground hover:bg-token-foreground/5 hover:text-token-foreground"
              onClick={onLoadMore}
            >
              <FormattedMessage
                id="workbench.projectAgentDockTargetSelector.loadMore"
                defaultMessage={"Load more"}
              />
            </button>
          ) : null}
        </div>
      </NodexPopoverContent>
    </NodexPopover>
  );
}
