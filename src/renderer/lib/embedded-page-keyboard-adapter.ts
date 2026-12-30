import { invokeRendererControl } from "./renderer-command";

/**
 * Tells Main that this window has moved the keyboard, to the embedded page with an id or away from
 * all of them. Answers once Chromium has nothing more to say about that.
 */
export const settleEmbeddedPageKeyboard = (to?: number): Promise<void> =>
  invokeRendererControl("embedded-page:keyboard-moved", Date.now(), to).catch(() => undefined);
