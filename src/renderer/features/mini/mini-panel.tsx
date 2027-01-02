import { useIntl } from "@/lib/i18n";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckmarkIcon } from "@/components/shared/icons";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import {
  MINI_DOCK_HEIGHT,
  miniDockWidth,
  NO_MINI_PREVIEWS,
  type MiniAnchor,
  type MiniPreviews,
  type MiniOpenTarget,
  type MiniPresentationEvent,
  type MiniWindowSave,
} from "../../../shared/mini";
import { LIBRARY_INBOX, type InboxScope } from "../../../shared/inbox";
import { useSaveWindowCommand } from "@/lib/use-mini-settings";
import { useComposerDictationCapabilityState } from "../dictation/use-composer-dictation-capability-state";
import { supportsComposerDictation } from "../local-conversation/view/composer/use-composer-dictation";
import { MiniCard, miniCardTitle } from "./mini-card";
import { MiniCardMenu } from "./mini-card-menu";
import { MiniComposer, useRestoreMiniDraft } from "./mini-composer";
import { MiniDock } from "./mini-dock";
import { MiniFlightCard, type MiniFlight } from "./mini-flight";
import { useChooseMiniLocation } from "./mini-location-menu";
import { miniHost } from "./mini-host";
import { miniCoverage, miniStatus, type MiniCard as MiniCardModel } from "./mini-model";
import { MINI_BASE_FOLD, MINI_BASE_OPEN, MINI_FADE, MINI_STACK_SPRING } from "./mini-motion";
import { usePausableTimeout } from "../readback/readback-timing";
import { MiniStack } from "./mini-stack";
import { CENTERED_ON_DOCK, MINI_SURFACE_CLASS, miniDrawnSurface } from "./mini-surface";
import { useMiniDockLayout } from "./use-mini-dock-layout";
import { useMiniActivity } from "./use-mini-activity";
import { MiniWindowSaveNotice } from "./mini-window-save";
import { startMiniDrag } from "./mini-drag";

/** Cards that follow their chat live; the rest show how they stand. */
const FOLLOWED_CARDS = 3;
const NOTICE_MS = 2_600;
const GLANCE_MS = 5_000;

type Notice =
  | { readonly kind: "saved"; readonly scope: InboxScope }
  | { readonly kind: "settled"; readonly sessionId: string; readonly unread: boolean }
  | { readonly kind: "failed" };

type Presentation =
  | { readonly kind: "hidden" }
  | { readonly kind: "resting" | "focused" | "notice"; readonly generation: number };

/** What took the keyboard: the composer, or one card's reply. */
type FocusTarget = { readonly kind: "composer" } | { readonly kind: "reply"; readonly key: string };

/**
 * Mini: Nodex's presence over other apps. A dock to start a chat or dictate one, the cards of the
 * chats that are the person's concern, what a working chat said it will do for a glance, the list
 * of chats at work when the person opens it, and the composer that grows from the dock. Main decides
 * where Mini sits, when it is on screen and when it holds the keyboard. The renderer draws the
 * surfaces around the dock center, growing away from the nearer vertical edge, and moves them
 * between those states rather than cutting: the composer opens out of the dock and folds back,
 * a sent message flies into its card, and the cards unfold from their stack.
 */
export function MiniPanel() {
  const intl = useIntl();
  const activity = useMiniActivity();
  const { cards, hidden, working } = activity;
  const [presentation, setPresentation] = useState<Presentation>({ kind: "hidden" });
  const [vertical, setVertical] = useState<MiniAnchor["vertical"]>("bottom");
  const [focusTarget, setFocusTarget] = useState<FocusTarget>({ kind: "composer" });
  const intended = useRef<FocusTarget | null>(null);
  const [expanded, setExpanded] = useState(false);
  // With nothing left to list, the next card arrives folded.
  if (expanded && cards.length === 0 && working.length === 0) setExpanded(false);
  const [overCards, setOverCards] = useState(false);
  const [dictateToken, setDictateToken] = useState(0);
  const [notice, setNotice] = useState<(Notice & { sequence: number }) | null>(null);
  const announce = (value: Notice) =>
    setNotice((previous) => ({ ...value, sequence: (previous?.sequence ?? 0) + 1 }));
  const failed = () => announce({ kind: "failed" });
  // A message just sent, on its way into its chat's card.
  const [flight, setFlight] = useState<MiniFlight | null>(null);
  const reducedMotion = useResolvedReducedMotion();
  const frameRef = useRef<HTMLDivElement>(null);
  const [previews, setPreviews] = useState<MiniPreviews>(NO_MINI_PREVIEWS);
  useEffect(() => miniHost.onPreviews(setPreviews), []);
  const dictation = useComposerDictationCapabilityState(supportsComposerDictation());
  const offers = {
    dictate: dictation?.isEnabled === true && dictation.capabilities.composer,
    saveWindow: useSaveWindowCommand().available,
  };
  const [windowSave, setWindowSave] = useState<MiniWindowSave | null>(null);
  useEffect(() => miniHost.onWindowSave(setWindowSave), []);

  const reported = useRef<boolean | null>(null);
  const holdsKeyboard = useRef(false);
  useEffect(() => {
    let generation: number | undefined;
    return miniHost.onPresentation((event: MiniPresentationEvent) => {
      if (event.kind !== "hidden") {
        // Drag ticks reposition the surfaces without rendering the card and composer trees.
        const frame = frameRef.current;
        frame?.style.setProperty("--mini-dock-x", `${event.dock.x}px`);
        frame?.style.setProperty("--mini-dock-y", `${event.dock.y}px`);
        setVertical(event.anchor.vertical);
      }
      if (event.generation === generation) return;
      generation = event.generation;
      // Main starts every presentation letting the pointer through.
      reported.current = null;
      holdsKeyboard.current = event.kind === "focused";
      if (!holdsKeyboard.current) blurActiveElement();
      if (event.kind === "hidden") {
        setPresentation({ kind: "hidden" });
        setExpanded(false);
        return;
      }
      setPresentation({ kind: event.kind, generation: event.generation });
      if (event.kind === "focused") {
        // The shortcut asks for the composer; a card's reply asks for itself.
        setFocusTarget(intended.current ?? { kind: "composer" });
        intended.current = null;
      }
    });
  }, []);
  useEffect(() => {
    // Without the keyboard Mini holds no focus, so no focus ring or tooltip lingers over the app
    // beneath; its controls still work by pointer.
    const onFocusIn = () => {
      if (!holdsKeyboard.current) blurActiveElement();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => miniHost.ready(), []);
  const showingNotice = notice !== null;
  const { chats, inbox } = activity;
  // Chats at work show only in the list the person opened.
  const listing = expanded && working.length > 0;
  const hasHidden = hidden.length > 0;
  useEffect(
    () =>
      miniHost.activity(
        miniCoverage({ chats, inbox, cards, notice: showingNotice, listing, hasHidden }),
      ),
    [chats, inbox, cards, showingNotice, listing, hasHidden],
  );

  useEffect(() => {
    const report = (over: boolean) => {
      if (reported.current === over) return;
      reported.current = over;
      miniHost.pointer(over);
    };
    const onMove = (event: PointerEvent) => report(miniDrawnSurface(event.target) !== null);
    const onLeave = () => report(false);
    window.addEventListener("pointermove", onMove);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  const focusedGeneration = presentation.kind === "focused" ? presentation.generation : null;
  useEffect(() => {
    if (focusedGeneration === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (target instanceof Element && target.closest("[role='menu'], [role='listbox']")) return;
      event.preventDefault();
      miniHost.release(focusedGeneration);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusedGeneration]);

  const requestFocus = (target: FocusTarget) => {
    intended.current = target;
    setFocusTarget(target);
    miniHost.focus();
  };
  const release = () => {
    if (focusedGeneration !== null) miniHost.release(focusedGeneration);
  };
  const open = (target: MiniOpenTarget) => miniHost.open(target);
  const restoreDraft = useRestoreMiniDraft();
  const chooseLocation = useChooseMiniLocation();
  const openCard = (card: MiniCardModel) => {
    // A chat still starting has nothing to open yet; a failed one offers its own actions.
    if (card.kind === "starting") return;
    if (card.kind === "turn")
      open(
        card.sessionId
          ? { kind: "session", sessionId: card.sessionId }
          : { kind: "page", pageId: card.pageId },
      );
    else open({ kind: "session", sessionId: card.sessionId });
    activity.acted(card, "opened");
  };

  const composing = presentation.kind === "focused" && focusTarget.kind === "composer";
  const replyKey =
    presentation.kind === "focused" && focusTarget.kind === "reply" ? focusTarget.key : null;
  // A reply can disappear after a menu action or an update from another window.
  useEffect(() => {
    if (focusedGeneration === null || replyKey === null) return;
    if (cards.some((card) => card.key === replyKey)) return;
    if (listing && working.some((card) => card.key === replyKey)) return;
    miniHost.release(focusedGeneration);
  }, [focusedGeneration, replyKey, cards, listing, working]);
  // Put away, Mini comes on screen only to say how a window save stands: no dock and no cards.
  const atHand = presentation.kind === "resting" || presentation.kind === "focused";
  const showCards = (cards.length > 0 || listing) && atHand;
  // Cards that leave from under the pointer never report it leaving.
  if (overCards && !showCards) setOverCards(false);
  // A glance's clock runs while it is the front card and nobody is reading the cards.
  const front = cards[0];
  const glancing =
    front?.kind === "chat" &&
    front.glance &&
    showCards &&
    !expanded &&
    !overCards &&
    replyKey === null
      ? front.glance.id
      : null;
  const dockWidth = miniDockWidth(offers);
  useMiniDockLayout(frameRef, atHand, dockWidth);
  const stacked = !expanded && cards.length > 1;
  // Hiding never discards a chat Mini is still starting or could not start: those hold a message.
  const hideable = cards.filter((card) => card.kind !== "starting");
  const hideAll = () => {
    activity.hide(hideable);
    setExpanded(false);
  };
  const bottom = vertical === "bottom";
  const halfDock = MINI_DOCK_HEIGHT / 2;
  const outerInset = bottom
    ? `calc(100vh - var(--mini-dock-y) - ${halfDock}px)`
    : `calc(var(--mini-dock-y) - ${halfDock}px)`;
  const flightKey = flight ? `chat:${flight.sessionId}` : null;
  const flightCard = flight
    ? (cards.find((card) => card.kind !== "turn" && card.sessionId === flight.sessionId) ?? null)
    : null;

  const renderCard = (card: MiniCardModel, front: boolean) => (
    <MiniCard
      card={card}
      front={front}
      replying={replyKey === card.key}
      preview={card.sessionId ? (previews.chats[card.sessionId] ?? null) : null}
      onPreview={(visibility) =>
        card.sessionId ? miniHost.previewVisibility(card.sessionId, visibility) : undefined
      }
      onReply={(openReply) =>
        openReply ? requestFocus({ kind: "reply", key: card.key }) : release()
      }
      // A stack unfolds first, as a stack of notifications does; a card on its own opens in Nodex.
      onOpen={() => (stacked ? setExpanded(true) : openCard(card))}
      onHide={() => {
        if (hideable.length === 1) setExpanded(false);
        activity.hide([card]);
      }}
      onSettle={async () => {
        const settled = await activity.settle(card).catch(failed);
        if (!settled) return;
        announce({ kind: "settled", ...settled });
      }}
      onActed={(action) => activity.acted(card, action)}
      onRetryStart={() => activity.retryStart(card.sessionId ?? "")}
      onDiscardStart={() => {
        if (card.kind === "starting") void activity.takeBackStart(card.sessionId).catch(failed);
      }}
      onTakeBackStart={() =>
        void activity.takeBackStart(card.sessionId ?? "").then(async (start) => {
          if (!start) return;
          // The message returns with the place it was meant for.
          await Promise.all([restoreDraft(start.draft), chooseLocation(start.projectId)]);
          requestFocus({ kind: "composer" });
        })
      }
    />
  );

  return (
    <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>
      <div
        ref={frameRef}
        data-mini-frame
        onPointerDown={startMiniDrag}
        className={cn(
          "fixed inset-0 overflow-hidden select-none",
          presentation.kind === "hidden" && "invisible",
        )}
      >
        <div
          className={cn(
            "absolute inset-x-0 flex items-start gap-2",
            bottom ? "top-4 flex-col-reverse" : "bottom-4 flex-col",
          )}
          style={bottom ? { bottom: outerInset } : { top: outerInset }}
        >
          {/* Nearest the edge: the dock, or the composer grown out of it. */}
          <div className={cn("flex w-full shrink-0 flex-col gap-2", !atHand && "hidden")}>
            <MiniComposer
              projects={activity.projects}
              open={composing}
              // After a send the composer hurries out of the way of the message leaving it.
              fold={flight ? MINI_BASE_OPEN : MINI_BASE_FOLD}
              vertical={vertical}
              dockWidth={dockWidth}
              dock={
                <MiniDock
                  offers={offers}
                  cardCount={hideable.length + hidden.length + working.length}
                  hiddenCount={hidden.length}
                  cardsShown={hideable.length > 0 || listing}
                  status={miniStatus(activity)}
                  onNewChat={() => requestFocus({ kind: "composer" })}
                  onDictate={() => {
                    setDictateToken((token) => token + 1);
                    requestFocus({ kind: "composer" });
                  }}
                  onSaveWindow={() => miniHost.saveWindow()}
                  onToggleCards={() => {
                    if (hideable.length || listing) return hideAll();
                    if (hidden.length) activity.reveal();
                    setExpanded(hidden.length !== 1);
                  }}
                />
              }
              focusToken={
                composing && presentation.kind === "focused" ? presentation.generation + 1 : 0
              }
              dictateToken={dictateToken}
              onStart={(start, departing) => {
                // The message is on its way before its card can show, so the card never shows
                // ahead of it.
                setFlight(reducedMotion ? null : departing);
                return activity.start(start);
              }}
              onStarted={release}
              // Saving keeps the composer and the keyboard, so several thoughts go in one after
              // another.
              onSaved={(scope) => announce({ kind: "saved", scope })}
            />
          </div>
          <AnimatePresence initial={false} mode="popLayout">
            {notice ? (
              <MiniNotice
                key={notice.sequence}
                notice={notice}
                onExpire={() => setNotice(null)}
                onAction={() => {
                  setNotice(null);
                  if (notice.kind === "saved") open({ kind: "inbox", scope: notice.scope });
                  if (notice.kind === "settled") void activity.undoSettle(notice).catch(failed);
                }}
              />
            ) : null}
          </AnimatePresence>
          <AnimatePresence initial={false} mode="popLayout">
            {windowSave ? (
              <MiniWindowSaveNotice
                key={windowSave.id}
                save={windowSave}
                onAct={(action) => miniHost.actOnWindowSave(windowSave.id, action)}
                onOpen={() => {
                  open({ kind: "inbox", scope: LIBRARY_INBOX });
                  miniHost.actOnWindowSave(windowSave.id, "dismiss");
                }}
              />
            ) : null}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {showCards ? (
              <motion.div
                key="cards"
                className={cn(
                  CENTERED_ON_DOCK,
                  "flex min-h-0 w-[400px] max-w-[calc(100vw-24px)] flex-col",
                )}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={MINI_FADE}
              >
                {/* Steps aside, rather than jumping, as a notice comes and goes beneath it. */}
                <motion.div
                  layout="position"
                  layoutDependency={`${notice !== null}:${windowSave !== null}`}
                  transition={MINI_STACK_SPRING}
                  className="flex min-h-0 flex-col"
                  onPointerEnter={() => setOverCards(true)}
                  onPointerLeave={() => setOverCards(false)}
                >
                  <MiniCardMenu
                    cards={cards}
                    onRead={(card) => void activity.markRead(card).catch(failed)}
                    onSnooze={(card, until) => void activity.snooze(card, until).catch(failed)}
                  >
                    <MiniStack
                      cards={cards}
                      working={working}
                      expanded={expanded}
                      bottom={bottom}
                      hidden={flightKey}
                      maxHeight={`min(504px, max(0px, calc(100vh - ${outerInset} - 16px - var(--mini-base-height, ${MINI_DOCK_HEIGHT}px))))`}
                      renderCard={(card, { index }) =>
                        renderCard(card, index < FOLLOWED_CARDS && (expanded || index === 0))
                      }
                    />
                  </MiniCardMenu>
                </motion.div>
              </motion.div>
            ) : null}
          </AnimatePresence>
          {/* Outside the list, so it stays in reach however far the list is scrolled. */}
          <AnimatePresence initial={false}>
            {showCards && expanded ? (
              <motion.div
                key="stack-controls"
                className={cn(CENTERED_ON_DOCK, "flex shrink-0 items-center gap-1.5")}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={MINI_FADE}
              >
                <StackControl onClick={() => setExpanded(false)}>
                  {intl.formatMessage({ id: "mini.stack.showLess", defaultMessage: "Show less" })}
                </StackControl>
                {hideable.length > 0 ? (
                  <StackControl onClick={hideAll}>
                    {intl.formatMessage({ id: "mini.stack.hideAll", defaultMessage: "Hide all" })}
                  </StackControl>
                ) : null}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
        {activity.glances.map((glance) => (
          <GlanceClock
            key={glance.id}
            running={glance.id === glancing}
            onExpire={() => activity.expireGlance(glance.id)}
          />
        ))}
        {flight ? (
          <MiniFlightCard
            key={flight.sessionId}
            flight={flight}
            title={flightCard ? miniCardTitle(flightCard, intl) : flight.title}
            details={flightCard ? renderCard(flightCard, false) : null}
            findCard={() =>
              frameRef.current?.querySelector(`[data-mini-row="${flightKey}"]`) ?? null
            }
            settling={() => {
              // The stack still moves by as much as the base has left to fold.
              const base = frameRef.current?.querySelector("[data-mini-base]");
              const left = base ? base.getBoundingClientRect().height - MINI_DOCK_HEIGHT : 0;
              return bottom ? left : -left;
            }}
            onLanded={() => setFlight(null)}
          />
        ) : null}
      </div>
    </MotionConfig>
  );
}

function MiniNotice({
  notice,
  onExpire,
  onAction,
}: {
  readonly notice: Notice;
  readonly onExpire: () => void;
  readonly onAction: () => void;
}) {
  const intl = useIntl();
  const [hovered, setHovered] = useState(false);
  usePausableTimeout(notice.kind === "settled" ? 8000 : NOTICE_MS, hovered, onExpire);
  const saved = notice.kind === "saved";
  const failed = notice.kind === "failed";
  const label = failed
    ? intl.formatMessage({
        id: "mini.notice.failed",
        defaultMessage: "Couldn’t update this reminder",
      })
    : saved
      ? intl.formatMessage({ id: "mini.notice.saved", defaultMessage: "Saved to Inbox" })
      : intl.formatMessage({ id: "mini.notice.settled", defaultMessage: "Settled" });
  return (
    <motion.div
      className={cn(CENTERED_ON_DOCK, "shrink-0")}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={MINI_FADE}
    >
      <motion.button
        type="button"
        data-mini-drawn
        data-mini-content
        initial={{ scale: 0.92 }}
        animate={{ scale: 1 }}
        transition={MINI_STACK_SPRING}
        className={cn(
          "cursor-interaction inline-flex h-8 max-w-[calc(100vw-24px)] items-center gap-1.5 rounded-full px-3 text-xs",
          MINI_SURFACE_CLASS,
        )}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={onAction}
      >
        {saved ? <CheckmarkIcon className="icon-2xs text-token-charts-green" /> : null}
        {label}
        {!failed ? (
          <span className="text-token-text-link-foreground">
            {saved
              ? intl.formatMessage({ id: "mini.notice.open", defaultMessage: "Open" })
              : intl.formatMessage({ id: "inbox.useInboxActions.undo", defaultMessage: "Undo" })}
          </span>
        ) : null}
      </motion.button>
    </motion.div>
  );
}

/** Each glance keeps its own remaining time while another card is in front. */
function GlanceClock({
  running,
  onExpire,
}: {
  readonly running: boolean;
  readonly onExpire: () => void;
}) {
  usePausableTimeout(GLANCE_MS, !running, onExpire);
  return null;
}

function StackControl({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-mini-drawn
      data-mini-content
      className={cn(
        "cursor-interaction rounded-full px-2.5 py-1 text-[11px] text-token-text-secondary hover:text-token-foreground",
        MINI_SURFACE_CLASS,
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function blurActiveElement(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
