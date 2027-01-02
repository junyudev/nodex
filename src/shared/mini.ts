import type { MobileEventData } from "@nodex/mobile-protocol";

/**
 * Mini is Nodex's one presence over other apps: a dock that shows what your chats are doing,
 * cards for the ones that need you, a composer that starts a chat (`Enter`) or saves to the Inbox
 * (`Cmd/Ctrl+Enter`), and a home beside it for the live previews of agents using this computer. It is a client of the same Member companion contract the phone uses
 * (`@nodex/mobile-protocol`), so its chats, attention and actions read exactly as they do there.
 *
 * Main owns the panel window, its shortcut, where it sits, when it is on screen, whether it holds
 * the keyboard, and the previews docked beside it. The panel's renderer owns everything drawn in it.
 */

/** The renderer route the panel window loads. */
export const MINI_ROUTE = "/mini";

/** Main → panel renderer: how the panel is presented now. */
export const MINI_PRESENTATION_CHANNEL = "mini:presentation";

/** Main → panel renderer: one companion event (`changed`, `chat.activity`, `chat.patch`, …). */
export const MINI_COMPANION_EVENT_CHANNEL = "mini:companion:event";

/** Main → panel renderer: the chats with a live preview, and whether previews dock beside Mini. */
export const MINI_PREVIEWS_CHANNEL = "mini:previews";

/**
 * Main → panel renderer: the companion chat session ids in front of the person on this desktop
 * now, that is presented in a focused Workbench window while the screen is unlocked. Mini never
 * repeats a chat in front of the person, so it hides their cards. Sent whenever the set changes
 * and again whenever the panel renderer reports ready.
 */
export const MINI_SEEN_CHANNEL = "mini:seen";

/** The payload of `MINI_SEEN_CHANNEL`. */
export interface MiniSeen {
  readonly sessionIds: readonly string[];
}

/**
 * Main → panel renderer: a Readback to show, or one Main takes back (`ReadbackEvent`). While Mini
 * stands in for a chat's notifications, the chat's Readback shows on Mini instead of in a window.
 */
export const MINI_READBACK_CHANNEL = "mini:readback";

/**
 * Main → panel renderer: how saving a window to the Inbox stands, or null once there is nothing
 * to say. Sent whenever it changes and again whenever the panel renderer reports ready.
 */
export const MINI_WINDOW_SAVE_CHANNEL = "mini:window-save";

/** A system permission that a saved window needs: its picture, then its text. */
export type WindowSavePermission = "screen-recording" | "accessibility";

/** How saving the window in front of the person to the Inbox stands. */
export type MiniWindowSave = { readonly id: string } & (
  | { readonly kind: "saving"; readonly appName: string }
  | {
      readonly kind: "saved";
      readonly title: string;
      /** A small data URL of the picture. */
      readonly picture: string | null;
      /** What this window did not give, and the permission that would, if one is missing. */
      readonly missing: {
        readonly part: "picture" | "text";
        readonly permission: WindowSavePermission | null;
      } | null;
    }
  /** Captured and safe on this computer, but not in the Inbox yet. */
  | { readonly kind: "kept"; readonly title: string; readonly picture: string | null }
  | {
      readonly kind: "failed";
      readonly reason: "nodex-in-front" | "no-window" | "unreadable" | "not-kept";
    }
  | { readonly kind: "needs-permission"; readonly permission: WindowSavePermission }
);

/** What a person does about a window save from the panel. */
export const MINI_WINDOW_SAVE_ACTIONS = ["dismiss", "undo", "retry", "allow"] as const;

export type MiniWindowSaveAction = (typeof MINI_WINDOW_SAVE_ACTIONS)[number];

export const MINI_DOCK_HEIGHT = 40;

/** What the dock offers beside starting a chat. */
export interface MiniDockOffers {
  readonly dictate: boolean;
  readonly saveWindow: boolean;
}

/** Width of the pill with its optional buttons, in DIP. */
export const miniDockWidth = ({ dictate, saveWindow }: MiniDockOffers): number =>
  81 + (dictate ? 34 : 0) + (saveWindow ? 34 : 0);

export interface MiniPoint {
  readonly x: number;
  readonly y: number;
}

export interface MiniRect extends MiniPoint {
  readonly width: number;
  readonly height: number;
}

/** What Mini draws, in its window's coordinates, so previews can dock beside it. */
export interface MiniContentLayout {
  /** Everything Mini draws now: its dock or composer, its cards, a passing notice. */
  readonly content: MiniRect;
  /** The dock, or the composer while it is open: the edge docked previews line up with. */
  readonly base: MiniRect;
}

export type MiniPreviewVisibility = "shown" | "hidden";

/**
 * Live previews of agents using this computer (Computer Use, Browser Use), as Mini offers them.
 * A chat appears while its agent has a live preview; its visibility is the person's choice for it.
 */
export interface MiniPreviews {
  /** By companion chat session id. */
  readonly chats: Readonly<Record<string, MiniPreviewVisibility>>;
  /** Whether previews dock beside Mini now, rather than in a Nodex window. */
  readonly docked: boolean;
}

export const NO_MINI_PREVIEWS: MiniPreviews = { chats: {}, docked: false };

/**
 * The region of the display containing Mini's dock. Cards grow away from the nearer
 * vertical edge, and the region also determines which side hosts live previews.
 */
export interface MiniAnchor {
  readonly vertical: "top" | "bottom";
  readonly horizontal: "left" | "center" | "right";
}

export const DEFAULT_MINI_ANCHOR: MiniAnchor = { vertical: "bottom", horizontal: "center" };

/** How a shown Mini rests on screen, while it has something to draw or always. */
export const MINI_RESTING_MODES = ["active", "always"] as const;

export type MiniResting = (typeof MINI_RESTING_MODES)[number];

/**
 * Whether Mini is shown over other apps, and how it rests while shown. It starts hidden, and once
 * someone asks to see it, it stays in view; its shortcut opens it either way, and hiding it keeps
 * how it rests for when it is shown again.
 */
export interface MiniSettings {
  readonly shown: boolean;
  readonly resting: MiniResting;
}

export const DEFAULT_MINI_SETTINGS: MiniSettings = { shown: false, resting: "always" };

/**
 * When Mini is on screen without being asked for. With `active` it rests while it has something
 * to draw. With `always` it keeps resting. With `on-demand` it opens through its shortcut.
 */
export const MINI_VISIBILITIES = ["always", "active", "on-demand"] as const;

export type MiniVisibility = (typeof MINI_VISIBILITIES)[number];

export const miniVisibility = ({ shown, resting }: MiniSettings): MiniVisibility =>
  shown ? resting : "on-demand";

export type MiniHideReason =
  /** Escape, or the renderer released the keyboard with nothing to show. */
  | "dismissed"
  /** The person clicked into another app or window while Mini held the keyboard. */
  | "blurred"
  /** The shortcut was pressed while Mini held the keyboard. */
  | "toggled"
  /** Current activity or visibility settings keep a resting Mini off screen. */
  | "idle"
  /** Nodex opened what Mini pointed to, or the panel renderer was retired. */
  | "finished";

export interface MiniGeometry {
  readonly anchor: MiniAnchor;
  /** The dock center in window coordinates. */
  readonly dock: MiniPoint;
}

export type MiniPresentationEvent =
  | ({
      /** On screen and holding the keyboard; focus what the renderer last asked for. */
      readonly kind: "focused";
      readonly generation: number;
    } & MiniGeometry)
  | ({
      /** On screen without the keyboard: the dock and its cards. */
      readonly kind: "resting";
      readonly generation: number;
    } & MiniGeometry)
  | ({
      /**
       * On screen without the keyboard only to say how a window save stands, while Mini is
       * otherwise put away: no dock and no cards.
       */
      readonly kind: "notice";
      readonly generation: number;
    } & MiniGeometry)
  | {
      readonly kind: "hidden";
      readonly generation: number;
      readonly reason: MiniHideReason;
    };

/**
 * What Mini tells Main. While it rests, Mini tells the news of these chats and Page Turns with a
 * card instead of a system notification, and shows their Readbacks: every chat it lists and every
 * Turn it would show, also one whose card has stepped aside for now, since that news brings the
 * card back. A Mini resting `When active` stands in for them off screen too: their news is what
 * brings it on screen.
 */
export interface MiniCoverage {
  /** Chat session ids. */
  readonly chats: readonly string[];
  readonly turns: readonly MiniTurnRef[];
  /** Mini has a card or a passing notice to draw. */
  readonly showing: boolean;
}

export interface MiniTurnRef {
  readonly pageId: string;
  readonly episode: string;
}

export const EMPTY_MINI_COVERAGE: MiniCoverage = { chats: [], turns: [], showing: false };

export type MiniDrag =
  | { readonly phase: "start"; readonly x: number; readonly y: number }
  | { readonly phase: "end"; readonly snap: boolean };

/** What Mini can bring forward in a Nodex window. */
export type MiniOpenTarget =
  | { readonly kind: "inbox"; readonly scope: import("./inbox").InboxScope }
  | { readonly kind: "page"; readonly pageId: string }
  | { readonly kind: "session"; readonly sessionId: string }
  | { readonly kind: "settings" };

/** Companion methods the panel may call; everything else in the contract is the phone's alone. */
export const MINI_COMPANION_METHODS = [
  "projects.list",
  "chats.list",
  "chats.unread",
  "chats.start",
  "chat.open",
  "chat.close",
  "chat.send",
  "chat.stop",
  "chat.respond",
  "chat.markRead",
  "chat.setSettled",
  "chat.snooze",
  "inbox.window",
  "inbox.turns",
  "inbox.decide",
] as const;

type MiniCompanionEventName = "changed" | "chat.activity" | "chat.patch" | "chat.snapshot";

export type MiniCompanionEvent = {
  [K in MiniCompanionEventName]: {
    readonly event: K;
    readonly data: MobileEventData<K>;
  };
}[MiniCompanionEventName];

export type MiniCompanionMethod = (typeof MINI_COMPANION_METHODS)[number];

/**
 * A companion call's outcome. Errors keep the contract's own shape (`RpcError`) so the panel can
 * say what the phone would say.
 */
export type MiniCompanionResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: import("@nodex/mobile-protocol").RpcError };

/** IPC channels the panel renderer invokes; only the Mini panel window may call them. */
export interface MiniIpcApi {
  /** Where Mini's drawn content sits now; null while nothing is drawn. */
  "mini:layout": { args: [layout: MiniContentLayout | null, dockWidth: number]; result: void };
  /** Show or hide one chat's live preview, as its own preview controls would. */
  "mini:preview-visibility": {
    args: [sessionId: string, visibility: MiniPreviewVisibility];
    result: void;
  };
  /** The renderer mounted and can be shown. */
  "mini:ready": { args: []; result: void };
  /** Whether the pointer is over drawn content; elsewhere it reaches the app beneath. */
  "mini:pointer": { args: [overContent: boolean]; result: void };
  /** Which notifications Mini covers and whether it has something to draw. */
  "mini:activity": { args: [coverage: MiniCoverage]; result: void };
  /**
   * Move Mini with the pointer: `start` once it is held past a small threshold, from the screen
   * point where it was grabbed; `end` when it is released, with optional snapping.
   */
  "mini:drag": { args: [drag: MiniDrag]; result: void };
  /** Take the keyboard, for the composer or a card's reply. */
  "mini:focus": { args: []; result: void };
  /** Give the keyboard back, from the presentation that held it. */
  "mini:release": { args: [generation: number]; result: void };
  /** Bring a Nodex window forward showing the target; Mini keeps resting. */
  "mini:open": { args: [target: MiniOpenTarget]; result: void };
  /** Save the window behind Mini to the Inbox, as its shortcut does. */
  "mini:save-window": { args: []; result: void };
  /** Act on the window save the panel shows; one it no longer shows is left alone. */
  "mini:window-save-action": { args: [id: string, action: MiniWindowSaveAction]; result: void };
  /** Offer Mini's own menu at the pointer: Settings, and showing or hiding Mini. */
  "mini:menu": { args: []; result: void };
  /** One Member companion call, as the personal Space's owner on this desktop. */
  "mini:companion:invoke": {
    args: [method: MiniCompanionMethod, params: unknown];
    result: MiniCompanionResult;
  };
}
