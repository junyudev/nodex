/**
 * A message the person just sent rises out of the composer into its place in the transcript,
 * and the line saying its Agent is thinking fades in beneath it.
 *
 * The entrance belongs to the message, not to a DOM node: the pending row that shows the message
 * at once is replaced by the chat's own row for it, often while the entrance is still running.
 * The new row adopts the running animation by retargeting its effect, so the motion continues
 * without restarting or snapping.
 */

export type OutgoingMessageEntrance =
  /** An ordinary send: the message fades in while rising from just above the composer. */
  | "rise"
  /** A message steered into a running reply fades in where it lands. */
  | "fade"
  /** The thinking line that answers the message fades in. */
  | "thinking";

interface EntranceTiming {
  readonly durationMs: number;
  readonly easing: string;
}

const MESSAGE_TIMING: EntranceTiming = { durationMs: 150, easing: "ease-out" };
const THINKING_TIMING: EntranceTiming = { durationMs: 200, easing: "ease-out" };
/** The furthest a message rises, and the rise when no composer is in view. */
const MESSAGE_MAX_RISE_PX = 16;
/** Clearance kept between the message's start position and the composer's top edge. */
const MESSAGE_COMPOSER_CLEARANCE_PX = 8;
/** A mark that no row claims in time, such as a send to a chat out of view, lapses. */
const MARK_TTL_MS = 10_000;
/** Each message holds two marks: its own entrance and its thinking line's. */
const MAX_MARKS = 64;
const COMPOSER_SURFACE_SELECTOR =
  '[data-thread-scroll-footer="true"] [data-composer-surface="true"]';
const CONVERSATION_ROOT_SELECTOR = "[data-thread-user-message-navigation-portal-target]";

interface Mark {
  expiresAtMs: number;
  animation: Animation | null;
}

const marks = new Map<string, Mark>();

function markKey(clientUserMessageId: string, entrance: OutgoingMessageEntrance): string {
  return `${entrance === "thinking" ? "thinking" : "message"}:${clientUserMessageId}`;
}

function readMark(key: string): Mark | undefined {
  const mark = marks.get(key);
  if (mark && performance.now() > mark.expiresAtMs) {
    marks.delete(key);
    return undefined;
  }
  return mark;
}

function writeMark(key: string, expiresAtMs: number): void {
  marks.delete(key);
  marks.set(key, { expiresAtMs, animation: null });
}

/** Records that the person just sent this message, so its first rows enter with motion. */
export function markOutgoingMessageEntrance(clientUserMessageId: string): void {
  const expiresAtMs = performance.now() + MARK_TTL_MS;
  writeMark(markKey(clientUserMessageId, "rise"), expiresAtMs);
  writeMark(markKey(clientUserMessageId, "thinking"), expiresAtMs);
  for (const key of marks.keys()) {
    if (marks.size <= MAX_MARKS) break;
    marks.delete(key);
  }
}

/** The rise that starts the message just above the composer, never more than the maximum. */
function readMessageRisePx(node: HTMLElement): number {
  const composer = node
    .closest(CONVERSATION_ROOT_SELECTOR)
    ?.querySelector<HTMLElement>(COMPOSER_SURFACE_SELECTOR);
  if (!composer) return MESSAGE_MAX_RISE_PX;
  const zoom = node.currentCSSZoom || 1;
  const clearance =
    (composer.getBoundingClientRect().top - node.getBoundingClientRect().bottom) / zoom -
    MESSAGE_COMPOSER_CLEARANCE_PX;
  return Math.min(MESSAGE_MAX_RISE_PX, Math.max(0, clearance));
}

function startEntrance(node: HTMLElement, entrance: OutgoingMessageEntrance): Animation | null {
  const document = node.ownerDocument;
  if (document.hidden || typeof node.animate !== "function") return null;
  const keyframes: Keyframe[] =
    entrance === "rise"
      ? [
          { opacity: 0, transform: `translateY(${readMessageRisePx(node)}px)` },
          { opacity: 1, transform: "translateY(0)" },
        ]
      : [{ opacity: 0 }, { opacity: 1 }];
  const timing = entrance === "thinking" ? THINKING_TIMING : MESSAGE_TIMING;
  const animation = node.animate(keyframes, {
    duration: timing.durationMs,
    easing: timing.easing,
  });
  // A hidden window would resume the entrance long after the message landed.
  const cancelWhenHidden = () => {
    if (document.hidden) animation.cancel();
  };
  document.addEventListener("visibilitychange", cancelWhenHidden);
  const stopWatching = () => document.removeEventListener("visibilitychange", cancelWhenHidden);
  animation.finished.then(stopWatching, stopWatching);
  return animation;
}

function attachEntrance(
  key: string,
  mark: Mark,
  node: HTMLElement,
  entrance: OutgoingMessageEntrance,
): (() => void) | undefined {
  if (node.checkVisibility?.({ visibilityProperty: true }) === false) return;
  const animation = mark.animation ?? startEntrance(node, entrance);
  const effect = animation?.effect;
  if (!animation || typeof KeyframeEffect === "undefined" || !(effect instanceof KeyframeEffect)) {
    marks.delete(key);
    return;
  }
  // A replacement row continues the running entrance from its current time.
  effect.target = node;
  if (mark.animation === null) {
    mark.animation = animation;
    mark.expiresAtMs = performance.now() + MARK_TTL_MS;
    const release = () => {
      if (marks.get(key)?.animation === animation) marks.delete(key);
    };
    animation.finished.then(release, release);
  }
  return () => {
    if (effect.target !== node) return;
    effect.target = null;
    // The replacement row mounts in the same commit; only a row that never comes cancels it.
    queueMicrotask(() => {
      if (effect.target === null) animation.cancel();
    });
  };
}

/**
 * The ref for the element that carries an entrance for a just-sent message, or `undefined` when
 * there is none to run. Read it during render: only a message marked before its first row
 * rendered enters with motion.
 */
export function outgoingMessageEntranceRef(
  clientUserMessageId: string | null | undefined,
  entrance: OutgoingMessageEntrance,
  reducedMotion: boolean,
): ((node: HTMLElement | null) => (() => void) | undefined) | undefined {
  if (!clientUserMessageId || reducedMotion) return undefined;
  const key = markKey(clientUserMessageId, entrance);
  if (!readMark(key)) return undefined;
  return (node) => {
    if (!node) return;
    const mark = readMark(key);
    if (!mark) return;
    if (entrance !== "rise" || mark.animation) return attachEntrance(key, mark, node, entrance);
    // The ancestor list measures and places this turn in layout effects after the ref attaches.
    // Read the resulting clearance in the same turn of the event loop, ahead of paint.
    let detached = false;
    let cleanup: (() => void) | undefined;
    queueMicrotask(() => {
      if (detached || readMark(key) !== mark) return;
      cleanup = attachEntrance(key, mark, node, entrance);
    });
    return () => {
      detached = true;
      cleanup?.();
    };
  };
}
