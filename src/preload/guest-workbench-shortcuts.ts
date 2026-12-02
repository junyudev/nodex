export function isGuestTextInput(event: KeyboardEvent): boolean {
  return event.composedPath().some((target) => {
    const element = target as HTMLElement;
    return (
      typeof element.closest === "function" &&
      (element.isContentEditable || element.matches("input,textarea,select,[role='textbox']"))
    );
  });
}

export function mayUseGuestShortcut(event: KeyboardEvent): boolean {
  return (
    !event.isComposing &&
    !event.repeat &&
    event.keyCode !== 229 &&
    !["Process", "Dead", "AltGraph"].includes(event.key) &&
    !event.getModifierState("AltGraph")
  );
}
