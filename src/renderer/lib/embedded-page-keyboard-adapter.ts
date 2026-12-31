import type { EmbeddedPageHandover } from "../../shared/ipc-api";
import { invokeRendererControl } from "./renderer-command";

/** Coordinates taking and returning the keyboard with the window's embedded pages. */
export const settleEmbeddedPageKeyboard = (
  heardPress: number,
  to?: EmbeddedPageHandover,
): Promise<void> =>
  invokeRendererControl("embedded-page:keyboard-moved", heardPress, to).catch(() => undefined);
