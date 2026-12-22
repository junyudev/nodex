import type { BlockPropertyFieldMutationV2 } from "../../shared/block-property-mutations-v2";
import type { DatabaseApplyOperationV2 } from "../../shared/database-module-v2";

export type MembershipOf = (dataSourceId: string, pageId: string) => string | undefined;

interface DefinitionFences {
  readonly expectedRevision?: string;
  readonly expectedDataSourceRevision?: string;
  readonly expectedPropertyRevision?: string;
}

/** The resource behind each revision a definition operation expects. */
const definitionFences = (operation: DatabaseApplyOperationV2): DefinitionFences | null => {
  switch (operation.kind) {
    case "put_view":
    case "change_view_layout":
    case "move_view":
    case "delete_view":
      return { expectedRevision: `view:${operation.viewId}` };
    case "duplicate_view":
      return { expectedRevision: `view:${operation.sourceViewId}` };
    case "put_page_layout_entry":
      return { expectedRevision: `page_layout:${operation.dataSourceId}` };
    case "put_property":
    case "move_property":
    case "change_property_type":
    case "duplicate_property":
    case "delete_property":
    case "restore_property":
    case "permanently_delete_property":
      return {
        expectedDataSourceRevision: `source:${operation.dataSourceId}`,
        expectedPropertyRevision: `property:${operation.dataSourceId}:${operation.propertyId}`,
      };
    case "put_option":
    case "move_option":
    case "delete_option":
    case "delete_option_and_clear_values":
      return {
        expectedPropertyRevision: `property:${operation.dataSourceId}:${operation.propertyId}`,
      };
    default:
      return null;
  }
};

/** More addresses than one session edits before their canonical reads arrive. */
const MAX_CHAINED_ADDRESSES = 2_000;

/**
 * Lets this window edit a thing again before Core's canonical read catches up.
 * Every surface builds an edit from what it presents, and a presented value
 * still carries the revision it replaced. Core raises an address's revision by
 * one per write, so when this window's own acknowledged write moved an address
 * from `base` to `head`, a later edit expecting `base` was built over that
 * write and means `head`. A write from anyone else breaks the chain, so Core's
 * revision fence still rejects an edit built over a value someone else replaced.
 */
export class LocalRevisionChain {
  private readonly chains = new Map<string, { bases: ReadonlySet<number>; head: number }>();

  private revision(address: string | null, expected: number): number {
    const chain = address ? this.chains.get(address) : undefined;
    return chain?.bases.has(expected) ? chain.head : expected;
  }

  /** Records the revisions one of this window's writes committed. */
  record(storeEpoch: string, committedRevisions: Readonly<Record<string, number>>): void {
    for (const [resource, head] of Object.entries(committedRevisions)) {
      const address = `${storeEpoch}\0${resource}`;
      const chain = this.chains.get(address);
      if (chain && chain.head >= head) continue;
      const base = head - 1;
      this.chains.delete(address);
      this.chains.set(address, {
        bases: chain?.head === base ? new Set([...chain.bases, base]) : new Set([base]),
        head,
      });
    }
    while (this.chains.size > MAX_CHAINED_ADDRESSES)
      this.chains.delete(this.chains.keys().next().value!);
  }

  rebaseOperations(
    storeEpoch: string,
    operations: readonly DatabaseApplyOperationV2[],
    membershipOf: MembershipOf,
  ): readonly DatabaseApplyOperationV2[] {
    const position = (viewId: string, pageId: string, expected: number) =>
      this.revision(`${storeEpoch}\0position:${viewId}:${pageId}`, expected);
    const rebased = operations.map((operation): DatabaseApplyOperationV2 => {
      if (operation.kind === "edit_property_values") {
        const edits = operation.edits.map((item) => {
          const { edit } = item;
          if (!("expectedValueRevision" in edit)) return item;
          const membershipId = membershipOf(item.dataSourceId, item.pageId);
          const expectedValueRevision = this.revision(
            membershipId
              ? `${storeEpoch}\0value:${item.dataSourceId}:${membershipId}:${item.propertyId}`
              : null,
            edit.expectedValueRevision,
          );
          return expectedValueRevision === edit.expectedValueRevision
            ? item
            : { ...item, edit: { ...edit, expectedValueRevision } };
        });
        return edits.some((edit, index) => edit !== operation.edits[index])
          ? { ...operation, edits }
          : operation;
      }
      if (operation.kind === "position_page") {
        const expectedPositionRevision = position(
          operation.viewId,
          operation.pageId,
          operation.expectedPositionRevision,
        );
        return expectedPositionRevision === operation.expectedPositionRevision
          ? operation
          : { ...operation, expectedPositionRevision };
      }
      if (operation.kind === "position_pages") {
        const pages = operation.pages.map((page) => {
          const expectedPositionRevision = position(
            operation.viewId,
            page.pageId,
            page.expectedPositionRevision,
          );
          return expectedPositionRevision === page.expectedPositionRevision
            ? page
            : { ...page, expectedPositionRevision };
        });
        return pages.some((page, index) => page !== operation.pages[index])
          ? { ...operation, pages }
          : operation;
      }
      const fences = definitionFences(operation);
      if (!fences) return operation;
      const expected = operation as unknown as Readonly<Record<string, number>>;
      const moved = Object.entries(fences).flatMap(([field, resource]) => {
        const revision = this.revision(`${storeEpoch}\0${resource}`, expected[field]!);
        return revision === expected[field] ? [] : [[field, revision] as const];
      });
      return moved.length > 0 ? { ...operation, ...Object.fromEntries(moved) } : operation;
    });
    return rebased.some((operation, index) => operation !== operations[index])
      ? rebased
      : operations;
  }

  /** Forgets every chain; the next edits are fenced exactly as they were built. */
  clear(): void {
    this.chains.clear();
  }

  rebaseFields(
    storeEpoch: string,
    fields: readonly BlockPropertyFieldMutationV2[],
  ): readonly BlockPropertyFieldMutationV2[] {
    return fields.map((field) => {
      const expectedRevision = this.revision(
        `${storeEpoch}\0intrinsic:${field.blockId}:${field.propertyKey}`,
        field.expectedRevision,
      );
      return expectedRevision === field.expectedRevision ? field : { ...field, expectedRevision };
    });
  }
}
