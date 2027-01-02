export const TOOLBAR_BUTTON_BASE_CLASS =
  "border-token-border no-drag cursor-interaction flex items-center gap-1 border whitespace-nowrap select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 rounded-lg h-token-button-composer px-2 py-0 text-base leading-[18px] aspect-square justify-center !px-0";
export const TOOLBAR_BUTTON_GHOST_CLASS =
  "text-(--color-text-secondary-ghost) enabled:hover:bg-(--color-background-secondary-ghost-hover) enabled:hover:text-(--color-text-secondary-ghost-hover) enabled:active:bg-(--color-background-secondary-ghost-active) aria-expanded:bg-(--color-background-secondary-ghost-hover) aria-expanded:text-(--color-text-secondary-ghost-hover) border-transparent";
export const TOOLBAR_BUTTON_SECONDARY_CLASS =
  "text-(--color-text-secondary-ghost-hover) bg-(--color-background-secondary-ghost-hover) enabled:active:bg-(--color-background-secondary-ghost-active) border-transparent";
/**
 * Every titlebar control, from the sidebar toggle and history to chat actions, summary and panel
 * toggles, adds this round fill to the ghost or secondary treatment. Ink then only says state:
 * quiet at rest, full on hover or while open. Both ends share one band while the sidebar is
 * collapsed, so neither end gets an ink of its own.
 */
export const TITLEBAR_CONTROL_CLASS = "rounded-full";

/** Shortcut keycaps on panel tool tiles: compact pills. */
export const PANEL_TOOL_KEYCAP_CLASS = "h-4 rounded-full leading-none";
