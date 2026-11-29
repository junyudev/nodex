import type { KeyboardEvent } from "react";

/** Marks the button that opens one row of a list whose items open beside it. */
export const PREVIEW_ROW_ATTRIBUTE = "data-preview-row";

/** A selected row: the item open beside its list. */
export const PREVIEW_ROW_SELECTED_CLASS =
  "bg-token-foreground/[0.07] hover:bg-token-foreground/[0.07]";

/**
 * Arrow keys on a list whose rows open their items beside it: Up and Down move to the next row and
 * open it in place of the last preview, the way a mail list shows the message under the cursor.
 * Only a row's own button responds, so a search field or a row's menu keeps its arrow keys.
 */
export function handlePreviewListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const current = (event.target as HTMLElement).closest<HTMLElement>(`[${PREVIEW_ROW_ATTRIBUTE}]`);
  if (!current || !event.currentTarget.contains(current)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(`[${PREVIEW_ROW_ATTRIBUTE}]`)];
  const next = rows[rows.indexOf(current) + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
  next.click();
}
