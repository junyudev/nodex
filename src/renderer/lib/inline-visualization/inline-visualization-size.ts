export const INLINE_VISUALIZATION_MAX_HEIGHT = 10_000;
export const INLINE_VISUALIZATION_INITIAL_HEIGHT = 240;
/** Past about a screen a view folds, so one answer never buries the conversation around it. */
export const INLINE_VISUALIZATION_FOLD_ABOVE = 960;
export const INLINE_VISUALIZATION_FOLDED_HEIGHT = 640;

/** Room below a foldable view for the control that folds it. */
export const INLINE_VISUALIZATION_FOLD_CONTROL_HEIGHT = 28;

/** What a view takes up in the conversation; its page always keeps its full height. */
export function inlineVisualizationFold(height: number, unfolded: boolean) {
  const foldable = height > INLINE_VISUALIZATION_FOLD_ABOVE;
  const folded = foldable && !unfolded;
  const shown = folded ? INLINE_VISUALIZATION_FOLDED_HEIGHT : height;
  return {
    foldable,
    folded,
    shown,
    total: shown + (foldable ? INLINE_VISUALIZATION_FOLD_CONTROL_HEIGHT : 0),
  };
}

export function parseInlineVisualizationHeight(value: unknown): number | null {
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  const height = record?.height ?? value;
  if (typeof height !== "number" || !Number.isFinite(height) || height < 0) return null;
  if (
    record?.width !== undefined &&
    (typeof record.width !== "number" || !Number.isFinite(record.width) || record.width < 0)
  )
    return null;
  return Math.min(Math.ceil(height), INLINE_VISUALIZATION_MAX_HEIGHT);
}
