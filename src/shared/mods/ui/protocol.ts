import { NODEX_PLUGIN_NAMESPACE } from "../../agent-plugins/types";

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

/** What the document of a `ui` view carries besides the runtime. */
export interface ModUiProgram {
  readonly entry: string;
  /** CommonJS source by package-relative path. */
  readonly modules: Readonly<Record<string, string>>;
  /** Imported JSON and images, by path. */
  readonly assets: Readonly<Record<string, unknown>>;
  /** For each module, the path each relative import resolves to. */
  readonly imports: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly surface: ModUiSurface;
  readonly launch: Readonly<Record<string, unknown>>;
  /** What `useStored` finds at the start of a preview, which has nothing stored of its own. */
  readonly stored?: Readonly<Record<string, unknown>>;
}

/** Where a view is open. */
export const MOD_UI_SURFACES = ["rail", "chat", "page", "file", "sidebar"] as const;
export type ModUiSurface = (typeof MOD_UI_SURFACES)[number];

/** Ids of the two script elements in the document that the runtime reads. */
export const MOD_UI_PROGRAM_ELEMENT = "nodex-mod-program";
