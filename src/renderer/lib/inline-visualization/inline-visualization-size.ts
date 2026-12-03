export const INLINE_VISUALIZATION_MAX_HEIGHT = 10_000;
export const INLINE_VISUALIZATION_INITIAL_HEIGHT = 240;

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
