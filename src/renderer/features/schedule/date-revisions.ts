interface DatedEdit {
  readonly pageId: string;
  readonly propertyId: string;
  readonly revision: number;
}

/**
 * Core admits a date edit against the revision it replaces, and every write makes a new one, an
 * undo included. So an undo stands for the revision its edit had replaced, which lets the edits
 * before it be taken back too, and a drag made before the calendar is read again builds on the
 * last write here.
 */
export const createDateRevisions = () => {
  const latest = new Map<string, number>();
  const restored = new Map<string, number>();
  const at = ({ pageId, propertyId }: DatedEdit, revision: number) =>
    JSON.stringify([pageId, propertyId, revision]);
  const follow = (trail: ReadonlyMap<string, number>, edit: DatedEdit): number => {
    let { revision } = edit;
    for (let next = trail.get(at(edit, revision)); next; next = trail.get(at(edit, revision)))
      revision = next;
    return revision;
  };
  return {
    toReplace: (edit: DatedEdit, restores?: number) =>
      follow(restores === undefined ? latest : restored, edit),
    committed: (edit: DatedEdit, replaced: number, revision: number, restores?: number) => {
      latest.set(at(edit, replaced), revision);
      if (restores !== undefined) restored.set(at(edit, restores), revision);
    },
  };
};
