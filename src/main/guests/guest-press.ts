type InputListener = (event: unknown, input: unknown) => void;

interface PressSource {
  on(eventName: string, listener: InputListener): unknown;
  removeListener(eventName: string, listener: InputListener): unknown;
}

/**
 * Hears a person press in an embedded page, in whichever of its frames, until the returned function
 * is called. A finger raises no mouse event, and one that scrolls the page has not pressed in it.
 */
export function onGuestPress(guest: PressSource, listener: () => void): () => void {
  const presses = { "before-mouse-event": "mouseDown", "input-event": "gestureTap" } as const;
  const stops = Object.entries(presses).map(([eventName, press]) => {
    const onInput: InputListener = (_event, input) => {
      if ((input as { readonly type?: string }).type === press) listener();
    };
    guest.on(eventName, onInput);
    return () => guest.removeListener(eventName, onInput);
  });
  return () => {
    for (const stop of stops) stop();
  };
}
