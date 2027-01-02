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
  MINI_READBACK_CHANNEL,
  MINI_SEEN_CHANNEL,
  MINI_WINDOW_SAVE_CHANNEL,
  type MiniCompanionEvent,
  type MiniCompanionMethod,
  type MiniContentLayout,
  type MiniCoverage,
  type MiniDrag,
  type MiniOpenTarget,
  type MiniPresentationEvent,
  type MiniPreviews,
  type MiniPreviewVisibility,
  type MiniSeen,
  type MiniWindowSave,
  type MiniWindowSaveAction,
} from "../../../shared/mini";
import type { ReadbackEvent } from "../../../shared/readback";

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
  menu: () => void invokeRendererControl("mini:menu").catch(ignore),
  saveWindow: () => void invokeRendererControl("mini:save-window").catch(ignore),
  actOnWindowSave: (id: string, action: MiniWindowSaveAction) =>
    void invokeRendererControl("mini:window-save-action", id, action).catch(ignore),
  layout: (layout: MiniContentLayout | null, dockWidth: number) =>
    void invokeRendererControl("mini:layout", layout, dockWidth).catch(ignore),
  previewVisibility: (sessionId: string, visibility: MiniPreviewVisibility) =>
    void invokeRendererControl("mini:preview-visibility", sessionId, visibility).catch(ignore),
  onPreviews: (listener: (previews: MiniPreviews) => void): (() => void) =>
    window.api?.on(MINI_PREVIEWS_CHANNEL, (payload) => {
      if (isPreviews(payload)) listener(payload);
    }) ?? ignore,
  onSeen: (listener: (seen: MiniSeen) => void): (() => void) =>
    window.api?.on(MINI_SEEN_CHANNEL, (payload) => {
      if (isSeen(payload)) listener(payload);
    }) ?? ignore,
  onReadback: (listener: (event: ReadbackEvent) => void): (() => void) =>
    window.api?.on(MINI_READBACK_CHANNEL, (event) => {
      if (isReadbackEvent(event)) listener(event);
    }) ?? ignore,
  onWindowSave: (listener: (save: MiniWindowSave | null) => void): (() => void) =>
    window.api?.on(MINI_WINDOW_SAVE_CHANNEL, (payload) => {
      if (payload === null || isWindowSave(payload)) listener(payload);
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
    (kind === "focused" || kind === "resting" || kind === "notice" || kind === "hidden")
  );
}

function isWindowSave(value: unknown): value is MiniWindowSave {
  if (typeof value !== "object" || value === null) return false;
  const { id, kind } = value as { id?: unknown; kind?: unknown };
  return typeof id === "string" && typeof kind === "string";
}

function isCompanionEvent(value: unknown): value is MiniCompanionEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { event?: unknown }).event === "string" &&
    "data" in value
  );
}

function isReadbackEvent(value: unknown): value is ReadbackEvent {
  if (typeof value !== "object" || value === null) return false;
  const event = value as { type?: unknown; id?: unknown; readback?: unknown };
  if (event.type === "withdraw") return typeof event.id === "string";
  if (event.type !== "show" || typeof event.readback !== "object" || event.readback === null)
    return false;
  const { id, sessionId, runId, text } = event.readback as Record<string, unknown>;
  return [id, sessionId, runId, text].every((field) => typeof field === "string");
}

function isSeen(value: unknown): value is MiniSeen {
  if (typeof value !== "object" || value === null) return false;
  const { sessionIds } = value as { sessionIds?: unknown };
  return (
    Array.isArray(sessionIds) &&
    sessionIds.every((id: unknown) => typeof id === "string" && id.length > 0)
  );
}

function isPreviews(value: unknown): value is MiniPreviews {
  if (typeof value !== "object" || value === null) return false;
  const { chats, docked } = value as { chats?: unknown; docked?: unknown };
  return typeof docked === "boolean" && typeof chats === "object" && chats !== null;
}
