import { useIntl, FormattedMessage } from "@/lib/i18n";
import { commandTitleMessage } from "../../../shared/command-keybindings";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  InboxIcon,
  NewChatIcon,
  SettingsSearchIcon,
  TitlebarNewChatIcon,
} from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { ShortcutKeycaps } from "@/components/ui/shortcut-keycaps";
import { cn } from "@/lib/utils";
import { SidebarStatusIndicator } from "./sidebar-status-indicator";
import { WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS } from "./workbench-sidebar-frame";

export const SIDEBAR_NEW_CHAT_ROW_CLASS = `relative h-[var(--height-token-nav-row)] px-row-x py-row-y cursor-interaction shrink-0 items-center overflow-hidden rounded-lg text-left text-sm ${WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS} disabled:cursor-not-allowed disabled:opacity-50 gap-2 flex w-full hover:bg-token-list-hover-background group`;
export const SIDEBAR_PROJECT_NEW_CHAT_BUTTON_CLASS =
  "border-token-border no-drag cursor-interaction flex items-center gap-1 border whitespace-nowrap select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 rounded-full electron:rounded-md text-token-muted-foreground enabled:hover:bg-transparent aria-expanded:bg-transparent hover:text-token-foreground border-transparent electron:p-1 electron:[&>svg]:icon-sm flex items-center justify-center p-0.5 h-6 w-6 rounded-md !p-1";
export const SIDEBAR_COLLAPSED_CHROME_BUTTON_CLASS =
  "border-token-border no-drag cursor-interaction flex items-center gap-1 border whitespace-nowrap select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 rounded-lg h-token-button-composer px-2 py-0 text-base leading-[18px] aspect-square justify-center !px-0 text-token-text-tertiary enabled:hover:bg-token-list-hover-background aria-expanded:bg-token-list-hover-background border-transparent";
export const SIDEBAR_SCROLL_AREA_CLASS =
  "sidebar-scroll-fade-mask relative isolate flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto pt-1 [contain:layout_paint]";

export const SIDEBAR_HEADER_TOOL_BUTTON_CLASS =
  "no-drag flex size-7 cursor-interaction items-center justify-center rounded-lg text-(--color-text-secondary-ghost) select-none outline-none hover:bg-(--color-background-secondary-ghost-hover) hover:text-(--color-text-secondary-ghost-hover) active:bg-(--color-background-secondary-ghost-active) focus-visible:ring-2 focus-visible:ring-token-focus-border aria-expanded:bg-(--color-background-secondary-ghost-hover) aria-expanded:text-(--color-text-secondary-ghost-hover)";

interface SidebarScrollChromeState {
  scrolledContentUnderHeader: boolean;
  hasContentBelow: boolean;
}

const INITIAL_SIDEBAR_SCROLL_CHROME_STATE: SidebarScrollChromeState = {
  scrolledContentUnderHeader: false,
  hasContentBelow: false,
};

function getSidebarScrollChromeStyle({
  scrolledContentUnderHeader,
  hasContentBelow,
}: SidebarScrollChromeState): CSSProperties {
  return {
    "--sidebar-footer-height": "0px",
    "--sidebar-scroll-footer-edge-offset": hasContentBelow ? "0px" : "calc(var(--spacing) * 10)",
    "--sidebar-scroll-header-fade-distance": scrolledContentUnderHeader
      ? "calc(var(--spacing) * 4)"
      : "1px",
    "--sidebar-scroll-header-fade-start": scrolledContentUnderHeader ? "var(--spacing)" : "0px",
  } as CSSProperties;
}

export function useSidebarScrollChrome() {
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState(INITIAL_SIDEBAR_SCROLL_CHROME_STATE);

  const syncScrollChrome = useCallback(() => {
    const scrollArea = scrollAreaRef.current;
    if (!scrollArea) return;

    const nextState = {
      scrolledContentUnderHeader: scrollArea.scrollTop > 0,
      hasContentBelow: scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop > 1,
    };
    setState((currentState) =>
      currentState.scrolledContentUnderHeader === nextState.scrolledContentUnderHeader &&
      currentState.hasContentBelow === nextState.hasContentBelow
        ? currentState
        : nextState,
    );
  }, []);

  useLayoutEffect(() => {
    const scrollArea = scrollAreaRef.current;
    if (!scrollArea) return undefined;

    syncScrollChrome();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", syncScrollChrome);
      return () => window.removeEventListener("resize", syncScrollChrome);
    }

    const resizeObserver = new ResizeObserver(syncScrollChrome);
    resizeObserver.observe(scrollArea);
    Array.from(scrollArea.children).forEach((child) => resizeObserver.observe(child));
    return () => resizeObserver.disconnect();
  }, [syncScrollChrome]);

  return {
    scrollAreaRef,
    scrollChromeStyle: getSidebarScrollChromeStyle(state),
    scrolledContentUnderHeader: state.scrolledContentUnderHeader,
    hasContentBelow: state.hasContentBelow,
    syncScrollChrome,
  };
}

export interface SidebarInboxEntry {
  readonly active: boolean;
  readonly count: number;
  /** Something in it asks the reader for an answer or an approval. */
  readonly waiting?: boolean;
  readonly shortcutLabel: string;
  readonly onOpen: () => void;
}

/**
 * One header for every contextual sidebar destination: a 52px title row with
 * trailing tool buttons, then the destination's primary rows. Home and Space
 * keep the same title, search, and first-row positions, so switching
 * destinations never shifts the chrome. A title mark leads inside the title,
 * so it starts where every other title starts; an 18px mark and 6px gap set
 * the text on the same line as the labels of the rows below.
 */
/**
 * A sidebar's title row: the destination's name at the size every sidebar shares, with its tools
 * at the end. Settings and every workspace destination use it, so the title never moves between
 * them.
 */
export function WorkbenchSidebarTitleRow({
  title,
  titleMark,
  children,
}: {
  title: string;
  titleMark?: ReactNode;
  /** The title row's tools. */
  children?: ReactNode;
}) {
  return (
    <div
      data-workbench-sidebar-title-row=""
      className="ms-2 flex h-(--sidebar-navigation-header-height) min-w-0 items-center pe-1"
    >
      <h2 className="flex min-w-0 flex-1 items-center gap-1.5 text-[length:var(--text-heading-sm)] leading-6 font-semibold text-token-foreground select-none">
        {titleMark}
        <span className="min-w-0 truncate">{title}</span>
      </h2>
      {children ? <div className="flex shrink-0 items-center gap-1">{children}</div> : null}
    </div>
  );
}

/** A header Search that filters the sidebar in place instead of opening the command palette. */
export interface WorkbenchSidebarInlineSearch {
  readonly label: string;
  readonly expanded: boolean;
  readonly controlsId: string;
  readonly buttonRef?: Ref<HTMLButtonElement>;
  /** Shown under the title row while expanded. */
  readonly field: ReactNode;
}

export function WorkbenchSidebarHeader({
  title,
  titleMark,
  searchShortcutLabel,
  scrolledContentUnderHeader,
  onSearch,
  inlineSearch,
  tools,
  children,
}: {
  title: string;
  /** A decorative mark ahead of the title text. */
  titleMark?: ReactNode;
  searchShortcutLabel?: string;
  scrolledContentUnderHeader: boolean;
  onSearch: () => void;
  inlineSearch?: WorkbenchSidebarInlineSearch;
  /** The destination's own header tools, ahead of Search. */
  tools?: ReactNode;
  /** Primary rows pinned under the title; destinations without them scroll from the title. */
  children?: ReactNode;
}) {
  const intl = useIntl();
  const searchLabel =
    inlineSearch?.label ??
    intl.formatMessage(commandTitleMessage({ id: "searchAll", title: "Search" }));
  return (
    <div
      data-app-action-sidebar-scroll-header=""
      data-scrolled-content-under-header={scrolledContentUnderHeader}
      className={cn(
        "relative z-10 flex shrink-0 flex-col px-row-x",
        (children != null || inlineSearch?.expanded) && "pb-2",
        scrolledContentUnderHeader &&
          "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-[0.5px] after:bg-token-foreground/10 after:content-['']",
      )}
    >
      <WorkbenchSidebarTitleRow title={title} titleMark={titleMark}>
        {tools}
        <NodexTooltip
          tooltipContent={searchLabel}
          shortcutLabel={searchShortcutLabel}
          side="bottom"
        >
          <button
            ref={inlineSearch?.buttonRef}
            type="button"
            className={cn(
              SIDEBAR_HEADER_TOOL_BUTTON_CLASS,
              inlineSearch?.expanded &&
                "bg-token-charts-blue/10 text-token-charts-blue hover:bg-token-charts-blue/15 hover:text-token-charts-blue",
            )}
            aria-label={searchLabel}
            aria-expanded={inlineSearch ? inlineSearch.expanded : undefined}
            aria-controls={inlineSearch?.expanded ? inlineSearch.controlsId : undefined}
            onClick={onSearch}
          >
            <SettingsSearchIcon className="icon-xs" />
          </button>
        </NodexTooltip>
      </WorkbenchSidebarTitleRow>
      {inlineSearch?.expanded ? <div className="mb-1">{inlineSearch.field}</div> : null}
      {children == null ? null : <div className="flex flex-col gap-px">{children}</div>}
    </div>
  );
}

/**
 * The Inbox is the first place a new intention goes, so it sits above New chat. Its count is
 * the messages still in the Inbox; handling them brings it to zero.
 */
export function SidebarInboxButton({ entry }: { entry: SidebarInboxEntry }) {
  const intl = useIntl();
  return (
    <div className="shrink-0" data-testid="sidebar-inbox-row-wrapper">
      <button
        type="button"
        data-active={entry.active ? "true" : undefined}
        aria-current={entry.active ? "page" : undefined}
        className={cn(SIDEBAR_NEW_CHAT_ROW_CLASS, entry.active && "bg-token-list-hover-background")}
        onClick={entry.onOpen}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 text-base text-token-foreground">
          <InboxIcon className="icon-xs" />
          <span className="truncate">
            <FormattedMessage id="workbench.sidebarNewChatControls.inbox" defaultMessage="Inbox" />
          </span>
        </div>
        {entry.waiting ? (
          <span className="group-hover:hidden group-focus-visible:hidden">
            <SidebarStatusIndicator
              status="attention"
              label={intl.formatMessage({
                id: "workbench.sidebarNewChatControls.inboxWaiting",
                defaultMessage: "Something in the Inbox waits for your answer",
              })}
            />
          </span>
        ) : null}
        {entry.count > 0 ? (
          <span
            aria-label={intl.formatMessage(
              {
                id: "workbench.sidebarNewChatControls.inboxCount",
                defaultMessage: "{count} in Inbox",
              },
              { count: intl.formatNumber(entry.count, { useGrouping: false }) },
            )}
            className="text-xs text-token-description-foreground tabular-nums group-hover:hidden group-focus-visible:hidden"
          >
            {intl.formatNumber(entry.count, { useGrouping: false })}
          </span>
        ) : null}
        <span aria-hidden="true" className="hidden group-hover:inline group-focus-visible:inline">
          <ShortcutKeycaps keys={[entry.shortcutLabel]} tone="current" />
        </span>
      </button>
    </div>
  );
}

function stopProjectActionPropagation(
  event:
    | MouseEvent<HTMLButtonElement>
    | PointerEvent<HTMLButtonElement>
    | KeyboardEvent<HTMLButtonElement>,
) {
  event.stopPropagation();
}

export function SidebarNewChatButton({
  shortcutLabel,
  onClick,
}: {
  shortcutLabel: string;
  onClick: () => void;
}) {
  const intl = useIntl();
  return (
    <div className="shrink-0" data-testid="sidebar-new-chat-row-wrapper">
      <div className="flex flex-col gap-1">
        <div className="flex flex-col gap-px">
          <button type="button" className={SIDEBAR_NEW_CHAT_ROW_CLASS} onClick={onClick}>
            <div className="flex min-w-0 items-center text-base gap-2 flex-1 text-token-foreground">
              <TitlebarNewChatIcon className="icon-xs" />
              <span className="truncate">
                {intl.formatMessage(commandTitleMessage({ id: "newThread", title: "New chat" }))}
              </span>
            </div>
            <span
              aria-hidden="true"
              className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
            >
              <ShortcutKeycaps keys={[shortcutLabel]} tone="current" />
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function SidebarProjectNewChatButton({
  label,
  disabledLabel,
  disabled,
  className,
  onClick,
}: {
  label: string;
  disabledLabel?: string;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
}) {
  return (
    <SidebarProjectRowActionButton
      label={label}
      disabledLabel={disabledLabel}
      disabled={disabled}
      className={className}
      testId="project-new-chat-action-shell"
      onClick={onClick}
    >
      <NewChatIcon />
    </SidebarProjectRowActionButton>
  );
}

/** One of a Project row's hover actions: a quiet icon button named by its tooltip. */
export function SidebarProjectRowActionButton({
  label,
  disabledLabel,
  disabled,
  className,
  testId,
  shortcutLabel,
  onClick,
  children,
}: {
  label: string;
  disabledLabel?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
  shortcutLabel?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="relative mr-0.5 h-6 w-6 shrink-0" data-testid={testId}>
      <NodexTooltip
        delayOpen
        tooltipContent={disabled ? (disabledLabel ?? label) : label}
        shortcutLabel={disabled ? undefined : shortcutLabel}
        side="right"
      >
        <span
          className={cn(
            "inline-flex opacity-0 group-hover/folder-row:opacity-100 group-focus-within/folder-row:opacity-100",
            className,
          )}
        >
          <button
            type="button"
            className={SIDEBAR_PROJECT_NEW_CHAT_BUTTON_CLASS}
            aria-label={label}
            disabled={disabled}
            onPointerDown={stopProjectActionPropagation}
            onMouseDown={stopProjectActionPropagation}
            onKeyDown={stopProjectActionPropagation}
            onClick={(event) => {
              event.stopPropagation();
              onClick();
            }}
          >
            {children}
          </button>
        </span>
      </NodexTooltip>
    </div>
  );
}

export function SidebarCompactNewChatButton({
  label: labelProp,
  tooltipSide = "bottom",
  disabled,
  onClick,
}: {
  label?: string;
  tooltipSide?: "top" | "right" | "bottom" | "left";
  disabled?: boolean;
  onClick: () => void;
}) {
  const intl = useIntl();
  const label =
    labelProp ?? intl.formatMessage(commandTitleMessage({ id: "newThread", title: "New chat" }));
  return (
    <NodexTooltip delayOpen tooltipContent={label} side={tooltipSide}>
      <button
        type="button"
        className={SIDEBAR_COLLAPSED_CHROME_BUTTON_CLASS}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <TitlebarNewChatIcon className="icon-sm" />
      </button>
    </NodexTooltip>
  );
}
