/**
 * A workflow run's readable name. A script names itself with a slug, so `promo-film-foundation`
 * reads as "Promo film foundation"; a name already written as words stays as it is. Without a
 * name the description stands in, and without either the caller's fallback.
 */
export function workflowRunDisplayName(
  run: { readonly name?: string | undefined; readonly description?: string | undefined },
  fallback: string,
): string {
  const name = run.name?.trim();
  if (name) {
    if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(name)) return name;
    const words = name.replace(/[-_]+/gu, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  const description = run.description?.trim();
  if (description) return description;
  return fallback;
}
