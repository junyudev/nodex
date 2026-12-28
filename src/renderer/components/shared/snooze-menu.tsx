import { NativeMenuIcon } from "@/components/shared/icons/native-menu-icon";
import { useIntl } from "@/lib/i18n";
import {
  lazy,
  Suspense,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from "react";
import { NoReturnIcon, SnoozeIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { useNodexFloatingLayerHold } from "@/components/ui/floating-layer";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import {
  SNOOZE_CUSTOM,
  SNOOZE_CUSTOM_TITLE,
  SNOOZE_OPTIONS_TITLE,
  SNOOZE_UNTIL_WOKEN,
  describeChatSnooze,
  describeSnoozeReturn,
  formatChatSnoozeTime,
  snoozeChoices,
  type SnoozeEnd,
} from "@/lib/chat-snooze";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal, type ModalCloseProps } from "@/lib/modal-registry";
import { useSnoozeOptions } from "@/lib/snooze-options";
import { cn } from "@/lib/utils";

let customSnoozeFormPromise: Promise<typeof import("./custom-snooze-form")> | undefined;

/** Warms the custom picker, with its calendar and time reader, while a snooze menu is open. */
export function preloadCustomSnoozeForm() {
  customSnoozeFormPromise ??= import("./custom-snooze-form");
  return customSnoozeFormPromise;
}

const LazyCustomSnoozeForm = lazy(async () => ({
  default: (await preloadCustomSnoozeForm()).CustomSnoozeForm,
}));

const LazySnoozeOptionsEditor = lazy(async () => ({
  default: (await import("./snooze-options-editor")).SnoozeOptionsEditor,
}));

/** Picks any other time inside the surface that offered it, such as a hover card. */
export function InlineCustomSnooze(props: ComponentProps<typeof LazyCustomSnoozeForm>) {
  return (
    <Suspense fallback={<div aria-hidden="true" className="h-24 w-72 max-w-full" />}>
      <LazyCustomSnoozeForm {...props} />
    </Suspense>
  );
}

/**
 * The snooze choices every menu offers, read at `now`: the person's own options with when each
 * brings the item back, then waiting until it is woken, and any other time.
 */
export function SnoozeMenuItems({
  now,
  onChoose,
  onUntilWoken,
  onCustom,
}: {
  readonly now: Date;
  readonly onChoose: (until: string) => void;
  /** Sets the item aside without a return time; offered where that is possible. */
  readonly onUntilWoken?: () => void;
  readonly onCustom: (event: Event) => void;
}) {
  const intl = useIntl();
  const choices = snoozeChoices(useSnoozeOptions(), now, intl.locale);
  return (
    <>
      {choices.map((choice) => (
        <NodexDropdownItem
          key={choice.id}
          rightSlot={
            <span className="text-token-description-foreground tabular-nums">{choice.when}</span>
          }
          onSelect={() => onChoose(choice.until)}
        >
          {choice.name}
        </NodexDropdownItem>
      ))}
      {choices.length > 0 ? <NodexDropdownSeparator /> : null}
      {onUntilWoken ? (
        <NodexDropdownItem onSelect={onUntilWoken}>
          {intl.formatMessage(SNOOZE_UNTIL_WOKEN)}
        </NodexDropdownItem>
      ) : null}
      <NodexDropdownItem onSelect={onCustom}>{intl.formatMessage(SNOOZE_CUSTOM)}</NodexDropdownItem>
    </>
  );
}

/** Where the custom picker opens: its top edge, and its left edge or its middle. */
export interface SnoozePlace {
  readonly x: number;
  readonly y: number;
  readonly align?: "start" | "center";
}

/** The picker covers the pointer by this much, so the hand that asked for it is already there. */
const POINTER_INSET = { x: 20, y: 12 };

/** Opens the picker around a pointer. */
export const snoozePlaceAround = (pointer: {
  readonly x: number;
  readonly y: number;
}): SnoozePlace => ({ x: pointer.x - POINTER_INSET.x, y: pointer.y - POINTER_INSET.y });

/** Opens the picker over the menu item that was chosen, along the menu's own edge. */
function snoozePlaceOverItem(event: Event): SnoozePlace {
  const item = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null;
  const row = item?.getBoundingClientRect() ?? new DOMRect();
  const menu = item?.closest('[role="menu"]')?.getBoundingClientRect() ?? row;
  return { x: menu.left, y: row.top - POINTER_INSET.y };
}

interface CustomSnoozeRequest {
  readonly place: SnoozePlace;
  readonly onChoose: (until: string) => void;
  /** Where focus returns when the picker closes, while that is still on screen. */
  readonly returnFocus?: HTMLElement | null;
}

let settleOpenPicker = () => {};

/**
 * Opens the custom picker in place, from the window's modal host: whatever offered it can close or
 * move without taking the unfinished choice with it. Resolves once the picker closes, so its owner
 * can keep the item it is about in view until then.
 */
export function openCustomSnooze(
  appHandle: Parameters<typeof openModal>[0],
  request: CustomSnoozeRequest,
): Promise<void> {
  // One picker is open at a time; a second one ends the wait for the first.
  settleOpenPicker();
  return new Promise((resolve) => {
    settleOpenPicker = resolve;
    openModal(appHandle, CustomSnoozePopover, { ...request, onClose: resolve });
  });
}

export function useOpenCustomSnooze() {
  const appHandle = useScopeHandle(appScope);
  return (request: CustomSnoozeRequest) => openCustomSnooze(appHandle, request);
}

function CustomSnoozePopover({
  onClose,
  onChoose,
  place,
  returnFocus,
}: ModalCloseProps & CustomSnoozeRequest) {
  const intl = useIntl();
  return (
    <NodexPopover
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <NodexPopoverContent
        aria-label={intl.formatMessage(SNOOZE_CUSTOM_TITLE)}
        anchor={{ getBoundingClientRect: () => new DOMRect(place.x, place.y, 0, 0) }}
        align={place.align ?? "start"}
        sideOffset={0}
        // Near an edge it slides over the pointer instead of turning away from it.
        collisionAvoidance={{ side: "shift", align: "shift" }}
        finalFocus={() => (returnFocus?.isConnected ? returnFocus : true)}
        className={SNOOZE_POPOVER_CLASS}
      >
        <InlineCustomSnooze
          onChoose={(until) => {
            onChoose(until);
            onClose();
          }}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

const SNOOZE_POPOVER_CLASS = "w-auto overflow-visible p-2.5";

/**
 * Hands a menu over to the custom picker, which opens over the item that was chosen. It waits
 * until the menu has closed and returned focus to its trigger, and holds the surface the menu grew
 * from until the picker closes.
 */
export function useCustomSnoozeHandoff({
  onChoose,
  onClosed,
}: {
  readonly onChoose: (until: string) => void;
  readonly onClosed?: () => void;
}) {
  const openPicker = useOpenCustomSnooze();
  const requested = useRef<SnoozePlace | null>(null);
  const [picking, setPicking] = useState(false);
  useNodexFloatingLayerHold(picking);
  return {
    /** Custom was chosen; the picker opens as the menu finishes closing. */
    request: (event: Event) => {
      requested.current = snoozePlaceOverItem(event);
      setPicking(true);
    },
    /** Whether the closing menu is about to hand over. */
    isRequested: (): boolean => requested.current !== null,
    /**
     * Called from the menu's `finalFocus`: true when Custom was chosen, so the menu returns focus
     * to its trigger before the picker opens.
     */
    handOff: (): boolean => {
      const place = requested.current;
      if (!place) return false;
      requested.current = null;
      requestAnimationFrame(() => {
        const focused = document.activeElement;
        void openPicker({
          place,
          onChoose,
          returnFocus: focused instanceof HTMLElement ? focused : null,
        }).then(() => {
          setPicking(false);
          onClosed?.();
        });
      });
      return true;
    },
  };
}

/** The button in Settings that edits the snooze options, in place beneath it. */
export function SnoozeOptionsPopover({ children }: { readonly children: ReactElement }) {
  const intl = useIntl();
  return (
    <NodexPopover>
      <NodexPopoverTrigger>{children}</NodexPopoverTrigger>
      <NodexPopoverContent
        aria-label={intl.formatMessage(SNOOZE_OPTIONS_TITLE)}
        align="end"
        className={SNOOZE_POPOVER_CLASS}
      >
        <Suspense fallback={<div aria-hidden="true" className="h-56 w-84 max-w-full" />}>
          <LazySnoozeOptionsEditor />
        </Suspense>
      </NodexPopoverContent>
    </NodexPopover>
  );
}

const SNOOZE_STRIP_BUTTON_CLASS =
  "flex h-5 shrink-0 cursor-interaction items-center justify-center rounded-md text-sm leading-5 whitespace-nowrap hover:bg-token-list-hover-background hover:text-token-foreground focus-visible:bg-token-list-hover-background focus-visible:text-token-foreground focus-visible:outline-none";

/**
 * The snooze choices laid out on one line, for a surface that offers them without a menu, read at
 * `now`. The icon leads and opens the custom time; each option follows by its brief name and says,
 * on hover, when it brings the item back; `∞` ends the line and keeps the item away until its
 * person wakes it. While a snooze is set, the line says when the item returns and offers Wake
 * instead. Without `onChoose` the line only says when a set snooze returns.
 *
 * It lines up with facts listed beside 16px icons: the icon centers on their icon column and the
 * text starts where theirs does, once the caller bleeds the line by `-mx-1` for hover padding.
 * `data-snooze-strip-crowded` marks a line with every option in use, for a surface that has to
 * make room for it.
 */
export function SnoozeStrip({
  now,
  current,
  onChoose,
  onCustom,
  onWake,
  className,
}: {
  readonly now: Date;
  /** When the set snooze ends; undefined while none is set. */
  readonly current?: SnoozeEnd;
  readonly onChoose?: (until: SnoozeEnd, event: ReactMouseEvent) => void;
  /** Custom was chosen; the caller shows `InlineCustomSnooze` in this line's place. */
  readonly onCustom?: () => void;
  /** Ends a snooze early; offered while one is set. */
  readonly onWake?: () => void;
  readonly className?: string;
}) {
  const intl = useIntl();
  const choices = snoozeChoices(useSnoozeOptions(), now, intl.locale);
  const crowded = choices.length > 5;
  const untilWokenLabel = intl.formatMessage(SNOOZE_UNTIL_WOKEN);
  if (current === undefined && !onChoose) return null;
  const customLabel = intl.formatMessage(SNOOZE_CUSTOM);
  const icon =
    onChoose && onCustom ? (
      <NodexTooltip tooltipContent={customLabel} side="bottom">
        <button
          type="button"
          aria-label={customLabel}
          className={cn(SNOOZE_STRIP_BUTTON_CLASS, "ml-0.5 w-5 text-token-description-foreground")}
          data-snooze-strip-custom=""
          onPointerEnter={() => void preloadCustomSnoozeForm()}
          onFocus={() => void preloadCustomSnoozeForm()}
          onClick={onCustom}
        >
          <SnoozeIcon className="icon-xs" />
        </button>
      </NodexTooltip>
    ) : (
      <span
        aria-hidden="true"
        className="ml-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-token-description-foreground"
      >
        <SnoozeIcon className="icon-xs" />
      </span>
    );
  if (current !== undefined) {
    return (
      <div className={cn("flex h-6 min-w-0 items-center", className)} data-snooze-strip="snoozed">
        {icon}
        <span className="min-w-0 flex-1 truncate pl-1 text-sm leading-5 text-token-foreground">
          {describeChatSnooze(current, now, intl.locale)}
        </span>
        {onWake ? (
          <button
            type="button"
            className={cn(SNOOZE_STRIP_BUTTON_CLASS, "ml-2 px-1 text-token-text-secondary")}
            data-snooze-strip-wake=""
            onClick={onWake}
          >
            {intl.formatMessage({ id: "shared.snoozeMenu.wake", defaultMessage: "Wake" })}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label={intl.formatMessage({ id: "shared.snoozeMenu.snooze", defaultMessage: "Snooze" })}
      className={cn("flex h-6 min-w-0 items-center", className)}
      data-snooze-strip="choices"
      data-snooze-strip-crowded={crowded || undefined}
    >
      {icon}
      <div className={cn("flex min-w-0 items-center", crowded ? "gap-0.5" : "gap-1.5")}>
        {choices.map((choice) => (
          <NodexTooltip
            key={choice.id}
            side="bottom"
            tooltipContent={intl.formatMessage(
              { id: "shared.snoozeMenu.snoozeUntil", defaultMessage: "Snooze until {time}" },
              { time: formatChatSnoozeTime(choice.until, now, intl.locale) },
            )}
          >
            <button
              type="button"
              className={cn(SNOOZE_STRIP_BUTTON_CLASS, "px-1 text-token-text-secondary")}
              data-snooze-strip-option={choice.id}
              onClick={(event) => onChoose?.(choice.until, event)}
            >
              {choice.brief}
            </button>
          </NodexTooltip>
        ))}
        <NodexTooltip side="bottom" tooltipContent={untilWokenLabel}>
          <button
            type="button"
            aria-label={untilWokenLabel}
            className={cn(SNOOZE_STRIP_BUTTON_CLASS, "w-6 text-token-text-secondary")}
            data-snooze-strip-until-woken=""
            onClick={(event) => onChoose?.(null, event)}
          >
            <NoReturnIcon className="icon-xs" />
          </button>
        </NodexTooltip>
      </div>
    </div>
  );
}

/**
 * When something set aside comes back. Every place that snoozes a chat, a message or a Turn,
 * or changes when it returns, opens this one menu with the same choices.
 */
export function SnoozeMenu({
  label: suppliedLabel,
  current,
  trigger,
  align = "end",
  onChoose,
  onUntilWoken,
  onWake,
  onOpenChange,
  shortcutLabel,
}: {
  /** Names the trigger: its tooltip and accessible name. */
  readonly label?: string;
  /** When the set snooze ends; undefined while none is set. */
  readonly current?: SnoozeEnd;
  /** Replaces the quiet icon button, where the menu completes a labeled decision. */
  readonly trigger?: ReactElement;
  readonly align?: "start" | "end";
  readonly onChoose: (until: string) => void;
  /** Sets the item aside without a return time; offered where that is possible. */
  readonly onUntilWoken?: () => void;
  /** Ends a snooze early; offered while one is set. */
  readonly onWake?: () => void;
  /** The menu opened, or it closed along with the custom picker it can hand over to. */
  readonly onOpenChange?: (open: boolean) => void;
  readonly shortcutLabel?: string;
}) {
  const intl = useIntl();
  const label =
    suppliedLabel ??
    intl.formatMessage({ id: "shared.snoozeMenu.snooze", defaultMessage: "Snooze" });
  // The options are read when the menu opens, so "in 1 hour" counts from then.
  const [openedAt, setOpenedAt] = useState(() => new Date());
  const customSnooze = useCustomSnoozeHandoff({
    onChoose,
    onClosed: () => onOpenChange?.(false),
  });
  return (
    <NodexDropdownMenu
      align={align}
      finalFocus={() => {
        customSnooze.handOff();
        return true;
      }}
      triggerTooltipContent={label}
      triggerTooltipShortcutLabel={shortcutLabel}
      onOpenChange={(open) => {
        if (open) {
          setOpenedAt(new Date());
          void preloadCustomSnoozeForm();
        }
        // The custom picker goes on from the menu, so the item stays in use until it closes.
        if (open || !customSnooze.isRequested()) onOpenChange?.(open);
      }}
      triggerButton={
        trigger ?? (
          <NodexButton
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            className="text-token-description-foreground hover:text-token-foreground"
          >
            <SnoozeIcon className="icon-xs" />
          </NodexButton>
        )
      }
    >
      {current !== undefined ? (
        <>
          <NodexDropdownItem disabled>
            {describeSnoozeReturn(current, openedAt, intl.locale)}
          </NodexDropdownItem>
          {onWake ? (
            <NodexDropdownItem leftSlot={<NativeMenuIcon iconKey="play" />} onSelect={onWake}>
              {intl.formatMessage({ id: "shared.snoozeMenu.wake", defaultMessage: "Wake" })}
            </NodexDropdownItem>
          ) : null}
          <NodexDropdownSeparator />
        </>
      ) : null}
      <SnoozeMenuItems
        now={openedAt}
        onChoose={onChoose}
        onUntilWoken={onUntilWoken}
        onCustom={customSnooze.request}
      />
    </NodexDropdownMenu>
  );
}
