import type { ModLocalizations } from "../manifest";
import type { ModUiSurface } from "./protocol";
import type { ModUiTree } from "./tree";

/**
 * Main draws a picture of a native view for the Agent that writes it. The page it loads for that is
 * Nodex's own, with no preload: it receives a tree Main already checked and can reach nothing else.
 */
export const MOD_PREVIEW_ROUTE = "/mod-preview";

/** The function the page offers Main. It resolves to the height of what it drew, in CSS pixels. */
export const MOD_PREVIEW_DRAW = "nodexDrawModPreview";

export interface ModPreviewPicture {
  readonly tree: ModUiTree;
  readonly surface: ModUiSurface;
  readonly locale: string;
  readonly theme: "light" | "dark";
  readonly view: { readonly id: string; readonly title: string };
  readonly localizations?: ModLocalizations;
}

/** About the width a view has in each place when Nodex's window has its usual size. */
export const MOD_PREVIEW_WIDTHS: Readonly<Record<ModUiSurface, number>> = {
  sidebar: 288,
  rail: 820,
  chat: 440,
  page: 440,
  file: 820,
};
