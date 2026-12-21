import type {
  DatabaseApplyOperationV2,
  DatabaseApplyReceiptV2,
  DatabasePropertyValueMutationV2,
} from "../../shared/database-module-v2";

type MembershipOf = (dataSourceId: string, pageId: string) => string | undefined;

type RevisionFencedEdit = DatabasePropertyValueMutationV2 & {
  readonly edit: Extract<
    DatabasePropertyValueMutationV2["edit"],
    { readonly expectedValueRevision: number }
  >;
};

const revisionFenced = (edit: DatabasePropertyValueMutationV2): edit is RevisionFencedEdit =>
  "expectedValueRevision" in edit.edit;

/**
 * Lets one presentation owner accept successive edits to a value before Core's
 * canonical read catches up. Each edit is built from what the owner presents,
 * and an optimistic value still carries the revision it replaced. When this
 * owner's own acknowledged write moved an address from `base` to `head`, a later
 * edit expecting `base` was built over that write and means `head`. A write
 * from anyone else is never in the chain, so Core's revision fence still
 * rejects edits built over a value someone else replaced.
 */
export class DatabaseOwnRevisionChain {
  private readonly chains = new Map<string, { bases: ReadonlySet<number>; head: number }>();
  // An operation identity names one exact payload; a retry must not rebase again.
  private readonly sent = new Map<string, readonly DatabaseApplyOperationV2[]>();

  constructor(private readonly membershipOf: MembershipOf) {}

  private key(edit: DatabasePropertyValueMutationV2): string | null {
    const membershipId = this.membershipOf(edit.dataSourceId, edit.pageId);
    return membershipId ? `value:${edit.dataSourceId}:${membershipId}:${edit.propertyId}` : null;
  }

  rebase(
    operationId: string | undefined,
    operations: readonly DatabaseApplyOperationV2[],
  ): readonly DatabaseApplyOperationV2[] {
    const retained = operationId ? this.sent.get(operationId) : undefined;
    if (retained) return retained;
    let changed = false;
    const rebased = operations.map((operation) => {
      if (operation.kind !== "edit_property_values") return operation;
      const edits = operation.edits.map((edit) => {
        if (!revisionFenced(edit)) return edit;
        const key = this.key(edit);
        const chain = key ? this.chains.get(key) : undefined;
        if (!chain?.bases.has(edit.edit.expectedValueRevision)) return edit;
        changed = true;
        return { ...edit, edit: { ...edit.edit, expectedValueRevision: chain.head } };
      });
      return edits.some((edit, index) => edit !== operation.edits[index])
        ? { ...operation, edits }
        : operation;
    });
    const result = changed ? rebased : operations;
    if (operationId) this.sent.set(operationId, result);
    return result;
  }

  acknowledge(
    operationId: string | undefined,
    operations: readonly DatabaseApplyOperationV2[],
    receipt: Pick<DatabaseApplyReceiptV2, "committedRevisions"> | null,
  ): void {
    if (operationId) this.sent.delete(operationId);
    if (!receipt) return;
    for (const operation of operations) {
      if (operation.kind !== "edit_property_values") continue;
      for (const edit of operation.edits) {
        if (!revisionFenced(edit)) continue;
        const key = this.key(edit);
        const head = key ? receipt.committedRevisions[key] : undefined;
        if (!key || head === undefined) continue;
        const base = edit.edit.expectedValueRevision;
        const chain = this.chains.get(key);
        this.chains.set(key, {
          bases: chain?.head === base ? new Set([...chain.bases, base]) : new Set([base]),
          head,
        });
      }
    }
  }

  reject(operationId: string | undefined): void {
    if (operationId) this.sent.delete(operationId);
  }

  clear(): void {
    this.chains.clear();
    this.sent.clear();
  }
}
