/**
 * Pages this window is creating. A new Page opens the moment its id exists, so its reads wait
 * for the commit that creates it instead of finding no Page. The creator reports a refusal; the
 * read that follows then finds no Page, as for any Page that is gone.
 */
const creating = new Map<string, Promise<unknown>>();
const createdHere = new Set<string>();

export function trackPageCreation(pageId: string, creation: Promise<unknown>): void {
  createdHere.add(pageId);
  const settled = creation.then(
    () => undefined,
    () => undefined,
  );
  creating.set(pageId, settled);
  void settled.then(() => {
    if (creating.get(pageId) === settled) creating.delete(pageId);
  });
}

/** Resolves once a Page this window is creating exists; any other Page passes at once. */
export async function afterPageCreation(pageId: string): Promise<void> {
  const creation = creating.get(pageId);
  if (creation) await creation;
}

/** A Page this window created, which Core puts first among its siblings. */
export function isPageCreatedHere(pageId: string): boolean {
  return createdHere.has(pageId);
}
