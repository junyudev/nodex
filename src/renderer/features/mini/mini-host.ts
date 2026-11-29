import type { MobileParams, MobileResult, RpcError } from "@nodex/mobile-protocol";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
} from "@/lib/renderer-command";
import {
  MINI_COMPANION_EVENT_CHANNEL,
  MINI_PRESENTATION_CHANNEL,
  MINI_PREVIEWS_CHANNEL,
  type MiniCompanionEvent,
  type MiniCompanionMethod,
  type MiniContentLayout,
  type MiniCoverage,
  type MiniDrag,
  type MiniOpenTarget,
  type MiniPoint,
  type MiniPresentationEvent,
  type MiniPreviews,
  type MiniPreviewVisibility,
} from "../../../shared/mini";
import {
  MINI_BASE_CHANNEL,
  MINI_CURSOR_CHANNEL,
  type MiniBase,
  type MiniBaseSize,
} from "../../../shared/mini-pet";

const ignore = (): void => undefined;

/** A companion call the Host refused, with the reason it would give the phone. */
export class MiniCompanionError extends Error {
  readonly code: RpcError["code"];
  readonly retryable: boolean;
  constructor(error: RpcError) {
    super(error.message);
    this.name = "MiniCompanionError";
    this.code = error.code;
    this.retryable = error.retryable;
  }
}

export type { MiniCompanionEvent } from "../../../shared/mini";

/**
 * Mini's window, as Main presents it, and its companion session. Presentation requests are wishes
 * Main may already have overtaken, so they never fail the renderer; companion calls report what
 * the Host said.
 */
export const miniHost = {
  ready: () => void invokeRendererControl("mini:ready").catch(ignore),
  pointer: (overContent: boolean) =>
    void invokeRendererControl("mini:pointer", overContent).catch(ignore),
  activity: (coverage: MiniCoverage) =>
    void invokeRendererControl("mini:activity", coverage).catch(ignore),
  drag: (drag: MiniDrag) => void invokeRendererControl("mini:drag", drag).catch(ignore),
  focus: () => void invokeRendererControl("mini:focus").catch(ignore),
  release: (generation: number) =>
    void invokeRendererControl("mini:release", generation).catch(ignore),
  open: (target: MiniOpenTarget) => void invokeRendererControl("mini:open", target).catch(ignore),
  layout: (layout: MiniContentLayout | null, baseSize: MiniBaseSize) =>
    void invokeRendererControl("mini:layout", layout, baseSize).catch(ignore),
  previewVisibility: (sessionId: string, visibility: MiniPreviewVisibility) =>
    void invokeRendererControl("mini:preview-visibility", sessionId, visibility).catch(ignore),
  onBase: (listener: (base: MiniBase) => void): (() => void) =>
    window.api?.on(MINI_BASE_CHANNEL, (payload) => {
      if (isBase(payload)) listener(payload);
    }) ?? ignore,
  onCursor: (listener: (cursor: MiniPoint) => void): (() => void) =>
    window.api?.on(MINI_CURSOR_CHANNEL, (payload) => {
      if (isCursor(payload)) listener(payload);
    }) ?? ignore,
  onPreviews: (listener: (previews: MiniPreviews) => void): (() => void) =>
    window.api?.on(MINI_PREVIEWS_CHANNEL, (payload) => {
      if (isPreviews(payload)) listener(payload);
    }) ?? ignore,
  onPresentation: (listener: (event: MiniPresentationEvent) => void): (() => void) =>
    window.api?.on(MINI_PRESENTATION_CHANNEL, (event) => {
      if (isPresentation(event)) listener(event);
    }) ?? ignore,
  onCompanionEvent: (listener: (event: MiniCompanionEvent) => void): (() => void) =>
    window.api?.on(MINI_COMPANION_EVENT_CHANNEL, (payload) => {
      if (isCompanionEvent(payload)) listener(payload);
    }) ?? ignore,
};

const companionCommand = defineRendererCommand({
  authority: "main",
  channel: "mini:companion:invoke",
  key: "mini.companion.invoke",
  owner: "mini-panel",
  protocol: { kind: "returned_value" },
});

/** One Member companion call, as the phone would make it; throws what the Host refused. */
export async function companion<Method extends MiniCompanionMethod>(
  method: Method,
  params: MobileParams<Method>,
): Promise<MobileResult<Method>> {
  const result = await invokePlainCommand(companionCommand, method, params);
  if (!result.ok) throw new MiniCompanionError(result.error);
  return result.value as MobileResult<Method>;
}

function isPresentation(value: unknown): value is MiniPresentationEvent {
  if (typeof value !== "object" || value === null) return false;
  const { kind, generation } = value as { kind?: unknown; generation?: unknown };
  return (
    typeof generation === "number" &&
    (kind === "focused" || kind === "resting" || kind === "hidden")
  );
}

function isCompanionEvent(value: unknown): value is MiniCompanionEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { event?: unknown }).event === "string" &&
    "data" in value
  );
}

function isPreviews(value: unknown): value is MiniPreviews {
  if (typeof value !== "object" || value === null) return false;
  const { chats, docked } = value as { chats?: unknown; docked?: unknown };
  return typeof docked === "boolean" && typeof chats === "object" && chats !== null;
}

function isBase(value: unknown): value is MiniBase {
  if (typeof value !== "object" || value === null || !("look" in value)) return false;
  return (
    value.look === "dock" ||
    (value.look === "pet" && "pet" in value && typeof value.pet === "object" && value.pet !== null)
  );
}

function isCursor(value: unknown): value is MiniPoint {
  if (typeof value !== "object" || value === null) return false;
  const { x, y } = value as Partial<MiniPoint>;
  return Number.isFinite(x) && Number.isFinite(y);
}
