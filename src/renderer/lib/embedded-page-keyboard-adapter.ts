import { invokeRendererControl } from "./renderer-command";

/**
 * Tells Main that this window has moved the keyboard, to the embedded page with an id or away from
 * all of them, after it had heard of a press. Answers once Chromium has nothing more to say about
 * the move.
 */
export const settleEmbeddedPageKeyboard = (heardPress: number, to?: number): Promise<void> =>
  invokeRendererControl("embedded-page:keyboard-moved", heardPress, to).catch(() => undefined);
