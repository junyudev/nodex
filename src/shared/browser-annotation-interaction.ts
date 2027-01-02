export type BrowserAnnotationAction = "save" | "send";
/** Enter keeps a note on the page, and with ⌘ or Ctrl it goes to the chat at once. */
export function browserAnnotationKeyAction(input: {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing: boolean;
  repeat: boolean;
}): BrowserAnnotationAction | null {
  if (input.key !== "Enter" || input.shiftKey || input.isComposing || input.repeat) return null;
  return input.metaKey || input.ctrlKey ? "send" : "save";
}
export function browserAnnotationAvailability(input: {
  enabled: boolean;
  suspended: boolean;
  agentControlled: boolean;
}): boolean {
  return input.enabled && !input.suspended && !input.agentControlled;
}
