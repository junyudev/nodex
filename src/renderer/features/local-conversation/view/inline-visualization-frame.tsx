import { useResponsePreview } from "./use-response-preview";
import { FormattedMessage, getIntl, useIntl } from "@/lib/i18n";
import { openLink } from "@/lib/link-opening";
import { useLinkOpening } from "@/lib/web-link-navigation";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { FLOATING_PILL_CLASS } from "@/components/ui/floating-pill";
import { NodexRetainedModalFocusBoundary } from "@/components/ui/retained-modal-focus-boundary";
import { Maximize2 } from "@/components/shared/icons/generic-icons";
import {
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  PageIcon,
  PanelRightVisibleIcon,
} from "@/components/shared/icons";
import { EllipsisIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexButton, NodexIconButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import {
  createInlineVisualizationRuntime,
  type InlineVisualizationRuntime,
} from "../../../lib/inline-visualization/inline-visualization-runtime";
import {
  INLINE_VISUALIZATION_FOLD_CONTROL_HEIGHT,
  INLINE_VISUALIZATION_INITIAL_HEIGHT,
  inlineVisualizationFold,
} from "../../../lib/inline-visualization/inline-visualization-size";
import { inlineVisualizationPaintGutter } from "../../../lib/inline-visualization/inline-visualization-presentation";
import type { InlineVisualizationFollowUpMessage } from "../../../lib/inline-visualization/inline-visualization-follow-up-context";
import type {
  InlineVisualizationFrameOwner,
  InlineVisualizationFrameSnapshot,
} from "../../../lib/inline-visualization/inline-visualization-frame-owner";
import {
  InlineVisualizationFollowUpReview,
  useInlineVisualizationFollowUpReview,
} from "./inline-visualization-follow-up-review";
import { createInlineVisualizationWidgetStateOwner } from "../../../lib/inline-visualization/inline-visualization-widget-state";
import { InlineVisualizationAnnotationControls } from "./inline-visualization-annotation-controls";
const INITIAL = {
  status: "loading" as const,
  height: INLINE_VISUALIZATION_INITIAL_HEIGHT,
  fullscreenHeight: null,
  displayMode: "inline" as const,
  error: null,
};
const subscribeNothing = () => () => {};
const readInitial = () => INITIAL;
const TOOLBAR_CLASS =
  "flex items-center gap-0.5 rounded-lg bg-token-dropdown-background/90 p-0.5 shadow-sm ring-1 ring-token-border backdrop-blur";
export function InlineVisualizationFrameView({
  owner,
  id,
}: {
  readonly owner: InlineVisualizationFrameOwner;
  readonly id: string;
}) {
  const frame = useSyncExternalStore(
    (listener) => owner.subscribeFrame(id, listener),
    () => owner.readFrame(id),
  );
  if (!frame) return null;
  return <VisualizationFrame owner={owner} record={frame} />;
}
function VisualizationFrame({
  owner,
  record,
}: {
  owner: InlineVisualizationFrameOwner;
  record: InlineVisualizationFrameSnapshot;
}) {
  const intl = useIntl();
  const { id, title, fragment, stateIdentity, documentRevision, active, attempt, unfolded } =
    record;
  const name =
    title ||
    intl.formatMessage({
      id: "conversation.inlineVisualizationFrame.response",
      defaultMessage: "Interactive response",
    });
  const links = useLinkOpening();
  const html = fragment.contents;
  const gutter = inlineVisualizationPaintGutter(html);
  const scopeId = JSON.stringify([id, documentRevision]);
  const retry = () => owner.retry(id);
  const followUpReview = useInlineVisualizationFollowUpReview();
  const reviewFollowUp = followUpReview.review;
  const settleReview = followUpReview.settle;
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [runtime, setRuntime] = useState<InlineVisualizationRuntime | null>(null);
  const refreshPreview = useRef<() => void>(() => undefined);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  const [expandButton, setExpandButton] = useState<HTMLButtonElement | null>(null);
  // Conversation lifecycle changes update actions without replacing the retained document.
  const callbacks = useRef({ reviewFollowUp, openLink: links?.openLink });
  useLayoutEffect(() => {
    callbacks.current = { reviewFollowUp, openLink: links?.openLink };
  });
  const stateHostId = stateIdentity?.hostId;
  const stateThreadId = stateIdentity?.threadId;
  const stateTurnId = stateIdentity?.turnId;
  const statePath = stateIdentity?.path;
  useLayoutEffect(() => {
    if (!surface) return;
    const value = createInlineVisualizationRuntime({
      scopeId,
      html,
      hostId: stateHostId,
      openLink: (request) => callbacks.current.openLink?.(request) ?? openLink(request),
      readOpenNodexReference: () => owner.readOpenNodexReference(id),
      mountTarget: surface,
      ...(attempt === 0 ? { claimStandby: (locale) => owner.claimStandby(locale) } : {}),
      initialHeight: owner.readFrame(id)?.initialHeight,
      active: owner.isActive(id),
      onInlineHeight: (height) => owner.acceptHeight(id, documentRevision, height),
      onInteraction: () => {
        owner.noteInteraction(id);
        refreshPreview.current();
      },
      ...(stateHostId && stateThreadId && statePath
        ? {
            widgetState: createInlineVisualizationWidgetStateOwner({
              hostId: stateHostId,
              threadId: stateThreadId,
              path: statePath,
              ...(stateTurnId ? { turnId: stateTurnId } : {}),
            }),
          }
        : {}),
      onSubmitAnnotations: async (message) => owner.submitAnnotations(id, message),
      followUp: async (message: InlineVisualizationFollowUpMessage) => owner.followUp(id, message),
      reviewFollowUp: (message, signal) => callbacks.current.reviewFollowUp(message, signal),
    });
    setRuntime(value);
    return owner.attachRuntime(id, value);
  }, [
    surface,
    scopeId,
    html,
    owner,
    id,
    documentRevision,
    attempt,
    stateHostId,
    stateThreadId,
    statePath,
    stateTurnId,
  ]);
  const snapshot = useSyncExternalStore(
    runtime?.subscribe ?? subscribeNothing,
    runtime?.getSnapshot ?? readInitial,
    readInitial,
  );
  const expanded = snapshot.displayMode === "fullscreen";
  const previewKey =
    fragment.revisionKey && JSON.stringify([record.identity.threadId, fragment.revisionKey]);
  const preview = useResponsePreview(
    previewKey,
    runtime,
    active && !expanded && snapshot.status === "ready",
    snapshot.height,
    refreshPreview,
  );
  const still = snapshot.status !== "ready" ? preview : null;
  const showRetryBelow = still && snapshot.status === "error";
  const bodyHeight = still ? still.height + (showRetryBelow ? 40 : 0) : snapshot.height;
  useLayoutEffect(() => {
    if (!active || expanded || !still || !runtime) return;
    owner.acceptHeight(id, documentRevision, bodyHeight);
    return () => owner.acceptHeight(id, documentRevision, runtime.getSnapshot().height);
  }, [active, expanded, owner, id, documentRevision, still, bodyHeight, runtime]);
  const nativeHeight =
    (expanded ? (snapshot.fullscreenHeight ?? snapshot.height) : bodyHeight) + gutter;
  useLayoutEffect(() => {
    runtime?.setDisplayMode("inline");
  }, [runtime]);
  useLayoutEffect(() => {
    if (!active) runtime?.setDisplayMode("inline");
  }, [runtime, active]);
  useLayoutEffect(() => {
    if (!active) settleReview(null);
  }, [active, settleReview]);
  // The top layer escapes transformed transcript ancestors without reparenting the guest.
  useLayoutEffect(() => {
    const element = frame;
    if (!element || !expanded) return;
    element.showPopover();
    return () => {
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [expanded, frame]);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => {
      if (followUpReview.request) return;
      if (event.key !== "Escape" || event.defaultPrevented) return;
      runtime?.setDisplayMode("inline");
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [expanded, runtime, followUpReview.request]);
  const setMode = (mode: "inline" | "fullscreen") => {
    runtime?.setDisplayMode(mode);
  };
  const fold = inlineVisualizationFold(bodyHeight, unfolded);
  const toggleFold = () => {
    owner.setUnfolded(id, fold.folded);
    // Folding takes the end the person was reading with it; keep the view itself on screen.
    if (!fold.folded) requestAnimationFrame(() => boundary?.scrollIntoView({ block: "nearest" }));
  };
  const copyAsImage = async () => {
    if (!runtime || !owner.isActive(id) || snapshot.status !== "ready") return;
    try {
      await runtime.copyAsImage();
      if (!owner.isActive(id)) return;
      toast.success(
        getIntl().formatMessage({
          id: "conversation.inlineVisualizationFrame.copied",
          defaultMessage: "Response copied as image",
        }),
      );
    } catch {
      if (!owner.isActive(id)) return;
      toast.danger(
        getIntl().formatMessage({
          id: "conversation.inlineVisualizationFrame.copyFailed",
          defaultMessage: "Unable to copy response as image",
        }),
      );
    }
  };
  const copyImageLabel = intl.formatMessage({
    id: "conversation.inlineVisualizationFrame.copyImage",
    defaultMessage: "Copy as image",
  });
  return (
    <div
      ref={setBoundary}
      role="group"
      aria-label={name}
      data-inline-visualization="true"
      data-visualization-frame-id={id}
      data-visualization-active={active ? "true" : "false"}
      data-content-search-skip="true"
      data-visualization-status={snapshot.status}
      // The paint gutter's negative margins stay inside, so they never pull the text around it in.
      className="group/view flow-root"
      style={
        {
          "--visualize-paint-gutter": `${gutter / 2}px`,
          height: fold.total,
        } as CSSProperties
      }
    >
      <NodexRetainedModalFocusBoundary
        open={expanded}
        modalElement={frame}
        boundaryElement={boundary}
        triggerElement={expandButton}
        onClose={() => setMode("inline")}
      >
        <div
          ref={setFrame}
          popover={expanded ? "manual" : undefined}
          role={expanded ? "dialog" : undefined}
          aria-label={expanded ? name : undefined}
          aria-modal={expanded ? true : undefined}
          tabIndex={-1}
          onPointerDown={(event) => {
            if (!expanded || event.target !== event.currentTarget) return;
            event.preventDefault();
            setMode("inline");
          }}
          style={expanded ? undefined : { height: fold.shown }}
          className={cn(
            expanded
              ? "fixed inset-0 z-50 m-0 flex h-auto w-auto overflow-auto border-0 bg-token-main-surface-primary/90 p-8"
              : "relative",
          )}
        >
          <div
            data-visualization-preview-content={expanded ? "true" : undefined}
            className={
              expanded
                ? "m-auto w-full max-w-[80%] shrink-0 overflow-x-auto rounded-2xl border border-token-border-light bg-token-main-surface-primary p-8 shadow-2xl"
                : cn("h-full", fold.folded && "overflow-y-clip")
            }
          >
            <div
              className={`relative overflow-hidden rounded-lg ${expanded ? "w-full" : "-m-[var(--visualize-paint-gutter)] w-[calc(100%+var(--visualize-paint-gutter)*2)]"}`}
              style={{ height: nativeHeight }}
            >
              {still ? (
                <img
                  alt=""
                  aria-hidden="true"
                  src={still.url}
                  className={`absolute inset-0 z-10 size-full bg-token-main-surface-primary object-contain object-top ${showRetryBelow ? "pb-10" : ""}`}
                />
              ) : null}
              {snapshot.status === "loading" ? (
                <div
                  role="status"
                  aria-label={intl.formatMessage({
                    id: "conversation.inlineVisualizationFrame.loading",
                    defaultMessage: "Loading interactive response",
                  })}
                  className={
                    still
                      ? cn(
                          FLOATING_PILL_CLASS,
                          "absolute right-2 top-2 z-20 px-2 py-0.5 text-xs text-token-text-secondary",
                        )
                      : "absolute inset-0 animate-pulse bg-token-foreground/5"
                  }
                >
                  {still ? (
                    <FormattedMessage
                      id="conversation.inlineVisualizationFrame.restoring"
                      defaultMessage="Restoring interaction…"
                    />
                  ) : null}
                </div>
              ) : null}
              {snapshot.status === "error" ? (
                <div
                  role="alert"
                  className={
                    still
                      ? "absolute inset-x-0 bottom-0 z-20 flex h-10 items-center justify-end gap-1 px-2 text-sm text-token-text-secondary"
                      : "absolute inset-0 z-10 flex items-center justify-center gap-1 bg-token-main-surface-primary text-sm text-token-text-secondary"
                  }
                >
                  <span className="mr-2">
                    <FormattedMessage
                      id="conversation.inlineVisualizationFrame.loadFailed"
                      defaultMessage="This response couldn’t load"
                    />
                  </span>
                  <NodexButton
                    variant="ghostSecondary"
                    size="toolbar"
                    onClick={() => owner.readActions(id).openBeside()}
                  >
                    <FormattedMessage
                      id="conversation.inlineVisualizationFrame.openBeside"
                      defaultMessage="Open beside"
                    />
                  </NodexButton>
                  <NodexButton variant="ghostSecondary" size="toolbar" onClick={retry}>
                    <FormattedMessage
                      id="conversation.inlineVisualizationFrame.retry"
                      defaultMessage="Retry"
                    />
                  </NodexButton>
                </div>
              ) : null}
              <div ref={setSurface} inert={snapshot.status !== "ready"} className="h-full w-full" />
              {runtime ? (
                <InlineVisualizationAnnotationControls owner={runtime.annotations} />
              ) : null}
            </div>
          </div>
          {expanded ? (
            <div className={cn(TOOLBAR_CLASS, "absolute right-3 top-3 z-10")}>
              <NodexIconButton
                icon={CopyIcon}
                ariaLabel={copyImageLabel}
                size="default"
                onClick={() => void copyAsImage()}
              />
              <NodexIconButton
                icon={CloseIcon}
                ariaLabel={intl.formatMessage({
                  id: "conversation.inlineVisualizationFrame.exitFullscreen",
                  defaultMessage: "Exit fullscreen",
                })}
                size="default"
                onClick={() => setMode("inline")}
              />
            </div>
          ) : null}
          {!expanded && fold.folded ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-x-[var(--visualize-paint-gutter)] bottom-0 z-10 h-24 bg-linear-to-t from-token-main-surface-primary to-transparent"
            />
          ) : null}
          {snapshot.status === "ready" ? (
            // Across the view's top edge, where it covers the least of it, and sticky, so a view
            // taller than the chat keeps its actions within reach. It stays mounted in fullscreen,
            // which gives the keyboard back to the button that opened it.
            <div hidden={expanded} className="pointer-events-none absolute inset-y-0 right-0 z-10">
              <div
                data-visualization-toolbar="true"
                className={cn(
                  TOOLBAR_CLASS,
                  "pointer-events-auto sticky top-1 -mt-3 mr-1",
                  "opacity-0 transition-opacity group-hover/view:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100",
                )}
              >
                <NodexIconButton
                  icon={PanelRightVisibleIcon}
                  ariaLabel={intl.formatMessage({
                    id: "conversation.inlineVisualizationFrame.openBeside",
                    defaultMessage: "Open beside",
                  })}
                  size="sm"
                  onClick={() => owner.readActions(id).openBeside()}
                />
                <NodexIconButton
                  ref={setExpandButton}
                  icon={Maximize2}
                  ariaLabel={intl.formatMessage({
                    id: "conversation.inlineVisualizationFrame.openFullscreen",
                    defaultMessage: "Open fullscreen",
                  })}
                  size="sm"
                  onClick={() => setMode("fullscreen")}
                />
                <NodexDropdownMenu
                  align="end"
                  contentWidth="xs"
                  triggerButton={
                    <NodexIconButton
                      icon={EllipsisIcon}
                      ariaLabel={intl.formatMessage({
                        id: "conversation.inlineVisualizationFrame.more",
                        defaultMessage: "More options",
                      })}
                      size="sm"
                    />
                  }
                >
                  <NodexDropdownItem leftSlot={<CopyIcon />} onSelect={() => void copyAsImage()}>
                    {copyImageLabel}
                  </NodexDropdownItem>
                  <NodexDropdownSeparator />
                  <NodexDropdownItem
                    leftSlot={<PageIcon />}
                    onSelect={() => owner.readActions(id).saveToPage()}
                  >
                    {intl.formatMessage({
                      id: "conversation.inlineVisualizationFrame.saveToPage",
                      defaultMessage: "Save to Page…",
                    })}
                  </NodexDropdownItem>
                  <NodexDropdownItem
                    leftSlot={<DownloadIcon />}
                    onSelect={() => owner.readActions(id).saveCopy()}
                  >
                    {intl.formatMessage({
                      id: "conversation.inlineVisualizationFrame.saveCopy",
                      defaultMessage: "Save a copy…",
                    })}
                  </NodexDropdownItem>
                </NodexDropdownMenu>
              </div>
            </div>
          ) : null}
          <InlineVisualizationFollowUpReview
            request={followUpReview.request}
            settle={followUpReview.settle}
            portalContainer={expanded ? frame : undefined}
          />
        </div>
      </NodexRetainedModalFocusBoundary>
      {fold.foldable && !expanded ? (
        <button
          type="button"
          aria-expanded={!fold.folded}
          style={{ height: INLINE_VISUALIZATION_FOLD_CONTROL_HEIGHT }}
          className="text-size-chat flex cursor-interaction items-end gap-1 text-token-description-foreground hover:text-token-foreground"
          onClick={toggleFold}
        >
          <span>
            {fold.folded ? (
              <FormattedMessage
                id="conversation.inlineVisualizationFrame.showAll"
                defaultMessage="Show all"
              />
            ) : (
              <FormattedMessage
                id="conversation.inlineVisualizationFrame.showLess"
                defaultMessage="Show less"
              />
            )}
          </span>
          <ChevronDownIcon
            className={cn("icon-2xs mb-1 transition-transform", !fold.folded && "rotate-180")}
          />
        </button>
      ) : null}
    </div>
  );
}
