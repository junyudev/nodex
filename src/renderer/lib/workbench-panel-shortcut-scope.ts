import type { PanelId } from "@/lib/types";
import type { BrowserSidebarTabIdentity } from "../../shared/browser-sidebar";
import { findBrowserPagePlace, placeInLayout } from "./browser-page-place";

const PANEL_FOCUS_AREA_SELECTOR =
  '[data-app-shell-focus-area="right-panel"], [data-app-shell-focus-area="bottom-panel"]';
const PANEL_GROUP_LEAF_SELECTOR = "[data-panel-group-leaf-id]";

interface ShortcutTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => Element | null;
}

export interface PanelTabCycleScope {
  panelId: PanelId;
  leafId: string;
}

export function isCodexTerminalShortcutTarget(target: EventTarget | null): boolean {
  const element = target as ShortcutTargetLike | null;
  if (!element?.closest) return false;
  return Boolean(element.closest("[data-codex-terminal]"));
}

/** Marks a field, such as a Browser address bar, where tab shortcuts still close and switch tabs. */
const PANEL_TAB_SHORTCUTS_PASS_THROUGH_SELECTOR = "[data-panel-tab-shortcuts-pass-through]";

export function isFocusedPanelTabShortcutTargetBlocked(target: EventTarget | null): boolean {
  const element = target as ShortcutTargetLike | null;
  if (!element) return false;
  if (element.closest?.(PANEL_TAB_SHORTCUTS_PASS_THROUGH_SELECTOR)) return false;
  if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
    return true;
  }
  if (!element.closest) return Boolean(element.isContentEditable);
  if (element.closest("[role='dialog']")) return true;
  if (element.closest(".nfm-editor")) return false;
  return Boolean(element.isContentEditable || element.closest(".bn-editor, .bn-container"));
}

export function isWorkbenchPanelTabShortcutTargetBlocked(target: EventTarget | null): boolean {
  return isCodexTerminalShortcutTarget(target) || isFocusedPanelTabShortcutTargetBlocked(target);
}

export function resolveFocusedPanelTabCycleScope(
  target: EventTarget | null,
): PanelTabCycleScope | null {
  if (!(target as ShortcutTargetLike | null)?.closest) return null;

  const element = placeInLayout(target as Element);
  const focusArea = element.closest(PANEL_FOCUS_AREA_SELECTOR);
  const focusAreaId = focusArea?.getAttribute("data-app-shell-focus-area");
  const panelId =
    focusAreaId === "right-panel" ? "right" : focusAreaId === "bottom-panel" ? "bottom" : null;
  if (!panelId) return null;

  const leafId =
    element.closest(PANEL_GROUP_LEAF_SELECTOR)?.getAttribute("data-panel-group-leaf-id") ?? null;
  if (!leafId) return null;
  return { panelId, leafId };
}

export function isDocumentLevelShortcutTarget(target: EventTarget | null): boolean {
  if (typeof document === "undefined") return false;
  return target === document || target === document.body || target === document.documentElement;
}

const BROWSER_ADDRESS_SELECTOR = "[data-browser-sidebar-address-input='true']";

/** The panel group that shows a tab's page. */
export function resolveBrowserTabPanelScope(
  document: Document,
  tab: BrowserSidebarTabIdentity,
): PanelTabCycleScope | null {
  return resolveFocusedPanelTabCycleScope(findBrowserPagePlace(document, tab));
}

/** Prefer the focused Browser group, then the remembered group, then active groups. */
export function focusBrowserAddressBar(
  document: Document,
  rememberedScope: PanelTabCycleScope | null,
): boolean {
  const target = document.activeElement;
  const focusedLeaf = target && placeInLayout(target).closest(PANEL_GROUP_LEAF_SELECTOR);
  const addresses = Array.from(
    document.querySelectorAll<HTMLInputElement>(BROWSER_ADDRESS_SELECTOR),
  ).filter(
    (input) =>
      !input.disabled &&
      !input.closest("[hidden], [inert]") &&
      (input.checkVisibility?.({ visibilityProperty: true }) ?? true),
  );
  const address =
    addresses.find((input) => input === target || focusedLeaf?.contains(input)) ??
    addresses.find((input) => {
      const scope = resolveFocusedPanelTabCycleScope(input);
      return (
        scope !== null &&
        scope.panelId === rememberedScope?.panelId &&
        scope.leafId === rememberedScope.leafId
      );
    }) ??
    addresses.find((input) => input.closest('[data-panel-group-leaf-active="true"]')) ??
    (addresses.length === 1 ? addresses[0] : undefined);
  if (!address) return false;
  address.focus();
  address.select();
  return true;
}
