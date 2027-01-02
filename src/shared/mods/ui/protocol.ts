import { NODEX_PLUGIN_NAMESPACE } from "../../agent-plugins/types";
import type { ModModules } from "../module-loader";

/**
 * What a `ui` view and Nodex say to each other over the MCP Apps connection. The view's code runs
 * in the Mod's sandbox with Nodex's own runtime around it, so both ends ship together and the
 * messages need no version. Nodex still treats everything the view sends as untrusted.
 */
export const MOD_UI_METHODS = {
  /** `ModUiRender` → `{}`. The view sends the next tree after Nodex took this one. */
  render: `${NODEX_PLUGIN_NAMESPACE}/ui/render`,
  /** `ModUiProblem` → `{}`. */
  report: `${NODEX_PLUGIN_NAMESPACE}/ui/report`,
  /** Nodex → view: `ModUiEvent`. */
  event: `${NODEX_PLUGIN_NAMESPACE}/ui/event`,
  /** → `ModStoredState`. What the Mod keeps in this Space. */
  readStored: `${NODEX_PLUGIN_NAMESPACE}/ui/stored/read`,
  /** `ModUiStoredWrite` → `{ revision }`. */
  writeStored: `${NODEX_PLUGIN_NAMESPACE}/ui/stored/write`,
  /** Nodex → view: `ModStoredChange`, for what something other than this view wrote. */
  storedChanged: `${NODEX_PLUGIN_NAMESPACE}/ui/stored/changed`,
} as const;

/** Why a view that acts by itself may not open a link or send a message. */
export const MOD_UI_NEEDS_ACTION =
  "Nodex does this only right after the person did something in the view.";

/** An element as the view sends it. Strings in `c` are text. */
export interface ModUiWireNode {
  /** Stays with the element while it is on screen, and is not used again. */
  readonly i: number;
  readonly t: string;
  readonly p?: Readonly<Record<string, unknown>>;
  readonly c?: readonly (ModUiWireNode | string)[];
}

export interface ModUiRender {
  readonly tree: readonly (ModUiWireNode | string)[];
  /** The last event whose effects are in this tree. */
  readonly ack: number;
}

/** Something a person did in the view. */
export interface ModUiEvent {
  readonly seq: number;
  readonly node: number;
  readonly name: string;
  readonly value?: string | boolean;
}

/** A mistake in the view's code. A `fatal` one left nothing on screen. */
export interface ModUiProblem {
  readonly message: string;
  /** Package-relative file, with a line when it is known. */
  readonly path?: string;
  readonly fatal?: boolean;
}

/** Without a value, the key is removed. */
export interface ModUiStoredWrite {
  readonly key: string;
  readonly value?: unknown;
}

/** What the document of a `ui` view carries besides the runtime. */
export interface ModUiProgram extends ModModules {
  readonly surface: ModUiSurface;
  readonly launch: Readonly<Record<string, unknown>>;
}

/** Where a view is open. */
export const MOD_UI_SURFACES = ["rail", "chat", "page", "file", "sidebar"] as const;
export type ModUiSurface = (typeof MOD_UI_SURFACES)[number];

/** Ids of the two script elements in the document that the runtime reads. */
export const MOD_UI_PROGRAM_ELEMENT = "nodex-mod-program";
