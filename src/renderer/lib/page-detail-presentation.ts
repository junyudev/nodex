import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { stableStringifyDatabaseJson, type DatabaseJsonValue } from "../../shared/database-kernel";
import type { BlockPropertyFieldMutationV2 } from "../../shared/block-property-mutations-v2";
import type { DatabaseApplyOperationV2 } from "../../shared/database-module-v2";
import type { LibraryPageDetail, PageIntrinsicProperty } from "../../shared/page-detail";
import { databasePropertyInputValue } from "./database-view-operation-projection";
import {
  commitPageDetailMetadataPatchWithReceipt,
  commitPageDetailPropertyEditWithReceipt,
  compilePageDetailMetadataPatch,
  compilePageDetailPropertyEdit,
  type PageDetailMetadataMutationEnvelope,
  type PageDetailMetadataRuntimeDependencies,
} from "./page-detail-metadata-runtime";
import type { PageStageMetadataMutationResult } from "./page-stage-page";
import { ReceiptFencedOptimisticJournal } from "./receipt-fenced-optimistic-journal";

type MetadataEdit = Omit<
  Parameters<typeof commitPageDetailMetadataPatchWithReceipt>[0],
  "detail" | "dependencies"
>;
type PropertyEdit = Omit<
  Parameters<typeof commitPageDetailPropertyEditWithReceipt>[0],
  "detail" | "dependencies"
>;

/** The writes one Page Stage edit compiles to. */
interface PageDetailWrites {
  readonly operations: readonly DatabaseApplyOperationV2[];
  readonly fields: readonly BlockPropertyFieldMutationV2[];
}

/** The values one edit writes, shown on the Page before Core confirms them. */
export interface PageDetailPreview {
  readonly pageId: string;
  readonly storeEpoch: string;
  readonly values: readonly {
    readonly dataSourceId: string;
    readonly membershipId: string;
    readonly propertyId: string;
    readonly value: DatabaseJsonValue;
  }[];
  readonly intrinsic: readonly {
    readonly key: string;
    readonly value: PageIntrinsicProperty["value"];
  }[];
}

const sameJson = (left: unknown, right: unknown): boolean =>
  stableStringifyDatabaseJson(left) === stableStringifyDatabaseJson(right);

/**
 * The post-image of a compiled edit, for the writes whose result the Page alone predicts:
 * replaced and multi-select values and intrinsic properties. Relation edits are left to Core.
 */
export function previewPageDetailWrites(
  detail: LibraryPageDetail,
  writes: PageDetailWrites,
): PageDetailPreview {
  const context = detail.dataSourceContext;
  const values: PageDetailPreview["values"][number][] = [];
  if (context.kind === "member") {
    for (const operation of writes.operations) {
      if (operation.kind !== "edit_property_values") continue;
      for (const { propertyId, dataSourceId, edit } of operation.edits) {
        const address = {
          dataSourceId,
          membershipId: context.membership.membershipId,
          propertyId,
        };
        if (edit.kind === "replace") {
          values.push({ ...address, value: databasePropertyInputValue(edit.value) });
        } else if (edit.kind === "patch_set" && edit.delta.kind === "multi_select") {
          const current = context.values[propertyId]?.value;
          const removed = new Set<string>(edit.delta.removeOptionIds);
          const kept = (Array.isArray(current) ? current : []).filter(
            (optionId): optionId is string =>
              typeof optionId === "string" && !removed.has(optionId),
          );
          values.push({ ...address, value: [...new Set([...kept, ...edit.delta.addOptionIds])] });
        }
      }
    }
  }
  return {
    pageId: detail.page.pageId,
    storeEpoch: detail.storeEpoch,
    values,
    intrinsic: writes.fields.map((field) => ({ key: field.propertyKey, value: field.value })),
  };
}

/**
 * Shows a preview over the canonical Page detail. A value whose canonical revision has reached
 * the one Core committed for it shows as Core has it; until then the preview carries that
 * committed revision, so the next edit is fenced against the write it follows.
 */
export function applyPageDetailPreview(
  canonical: LibraryPageDetail,
  preview: PageDetailPreview,
  committedRevisions: Readonly<Record<string, number>>,
): LibraryPageDetail {
  if (canonical.page.pageId !== preview.pageId || canonical.storeEpoch !== preview.storeEpoch)
    return canonical;
  let dataSourceContext = canonical.dataSourceContext;
  const context = canonical.dataSourceContext;
  if (context.kind === "member") {
    let values: Record<string, (typeof context.values)[string]> | null = null;
    for (const intent of preview.values) {
      if (
        context.dataSource.dataSourceId !== intent.dataSourceId ||
        context.membership.membershipId !== intent.membershipId
      )
        continue;
      const property = context.properties.find(
        (candidate) => candidate.propertyId === intent.propertyId,
      );
      if (!property) continue;
      const current = context.values[intent.propertyId];
      const committed =
        committedRevisions[
          `value:${intent.dataSourceId}:${intent.membershipId}:${intent.propertyId}`
        ];
      if (committed !== undefined && current && current.revision >= committed) continue;
      const revision = committed ?? current?.revision ?? 0;
      if (current && current.revision === revision && sameJson(current.value, intent.value))
        continue;
      values ??= { ...context.values };
      values[intent.propertyId] = {
        propertyId: property.propertyId,
        valueType: property.valueType,
        value: intent.value,
        revision,
      };
    }
    if (values) dataSourceContext = { ...context, values };
  }
  let intrinsicProperties = canonical.intrinsicProperties;
  for (const intent of preview.intrinsic) {
    const index = intrinsicProperties.findIndex((property) => property.key === intent.key);
    const current = intrinsicProperties[index];
    if (!current) continue;
    const committed = committedRevisions[`intrinsic:${preview.pageId}:${intent.key}`];
    if (committed !== undefined && current.revision >= committed) continue;
    const revision = committed ?? current.revision;
    if (current.revision === revision && sameJson(current.value, intent.value)) continue;
    intrinsicProperties = intrinsicProperties.map((property, position) =>
      position === index ? { ...current, value: intent.value, revision } : property,
    );
  }
  return dataSourceContext === canonical.dataSourceContext &&
    intrinsicProperties === canonical.intrinsicProperties
    ? canonical
    : { ...canonical, dataSourceContext, intrinsicProperties };
}

class PageDetailEditNotApplied extends Error {}

/**
 * Owns what one Page Stage shows of its Page's metadata. An edit shows at once, commits against
 * the detail the Stage already holds, and stays shown until the Page detail read reaches its
 * commit; a rejected edit returns to what Core has.
 */
export class PageDetailPresentationStore {
  constructor(private readonly dependencies?: PageDetailMetadataRuntimeDependencies) {}

  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private presented: LibraryPageDetail | null = null;
  private readonly journal = new ReceiptFencedOptimisticJournal<LibraryPageDetail>({
    onChange: () => {
      this.revision += 1;
      for (const listener of [...this.listeners]) listener();
    },
  });

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = (): number => this.revision;
  markRendered = (token: number): void => this.journal.markRendered(token);
  dispose = (): void => this.journal.revoke("authority_revoked");

  project(canonical: LibraryPageDetail) {
    const projected = this.journal.project(canonical, {
      storeEpoch: canonical.storeEpoch,
      commitSeq: canonical.commitSeq,
    });
    this.presented = projected.model;
    return projected;
  }

  updateMetadata = (input: MetadataEdit): Promise<PageStageMetadataMutationResult> =>
    this.submit(
      input.pageId,
      (detail) => compilePageDetailMetadataPatch(detail, input.patch),
      (detail) =>
        commitPageDetailMetadataPatchWithReceipt({
          ...input,
          detail,
          dependencies: this.dependencies,
        }),
    );

  editProperty = (input: PropertyEdit): Promise<PageStageMetadataMutationResult> =>
    this.submit(
      input.pageId,
      (detail) => ({
        operations: compilePageDetailPropertyEdit(detail, input.propertyId, input.edit),
        fields: [],
      }),
      (detail) =>
        commitPageDetailPropertyEditWithReceipt({
          ...input,
          detail,
          dependencies: this.dependencies,
        }),
    );

  private async submit(
    pageId: string,
    compile: (detail: LibraryPageDetail) => PageDetailWrites,
    commit: (detail: LibraryPageDetail | null) => Promise<PageDetailMetadataMutationEnvelope>,
  ): Promise<PageStageMetadataMutationResult> {
    const detail = this.presented?.page.pageId === pageId ? this.presented : null;
    const preview = detail ? previewOf(detail, compile) : null;
    if (!detail || !preview) return (await commit(detail)).result;
    let envelope: PageDetailMetadataMutationEnvelope | undefined;
    let committedRevisions: Readonly<Record<string, number>> = {};
    const outcome = await this.journal.run<PageDetailMetadataMutationEnvelope>({
      conflictKeys: [
        ...preview.values.map((value) => `value:${value.propertyId}`),
        ...preview.intrinsic.map((field) => `intrinsic:${field.key}`),
      ],
      apply: (canonical) => applyPageDetailPreview(canonical, preview, committedRevisions),
      runRemote: async () => {
        envelope = await commit(detail);
        if (envelope.result.status !== "updated") throw new PageDetailEditNotApplied();
        return envelope;
      },
      getCommitCursor: (committed) => {
        committedRevisions = committed.committedRevisions ?? {};
        return committed.commitCursor;
      },
      // The commit's cursor alone retires the preview: a later write may have replaced its value.
      isCommitMaterialized: () => true,
      classifyFailure: () => "rejected",
    });
    if (outcome.ok && outcome.result) return outcome.result.result;
    if (envelope) return envelope.result;
    throw outcome.error;
  }
}

const previewOf = (
  detail: LibraryPageDetail,
  compile: (detail: LibraryPageDetail) => PageDetailWrites,
): PageDetailPreview | null => {
  let writes: PageDetailWrites;
  try {
    writes = compile(detail);
  } catch {
    // The commit compiles again and reports the same failure as its result.
    return null;
  }
  const preview = previewPageDetailWrites(detail, writes);
  return preview.values.length > 0 || preview.intrinsic.length > 0 ? preview : null;
};

/** A read of the observed revision, so a memoizing compiler re-projects on every journal change. */
function projectPageDetailPresentation(
  store: PageDetailPresentationStore,
  revision: number,
  canonical: LibraryPageDetail | undefined,
) {
  if (!canonical || revision !== store.getSnapshot())
    return { model: canonical, renderToken: null };
  return store.project(canonical);
}

/** The Page detail a Page Stage shows, with its own edits shown before Core confirms them. */
export function usePageDetailPresentation(
  pageId: string,
  canonical: LibraryPageDetail | undefined,
) {
  const [presentation, setPresentation] = useState(() => ({
    pageId,
    store: new PageDetailPresentationStore(),
  }));
  if (presentation.pageId !== pageId)
    setPresentation({ pageId, store: new PageDetailPresentationStore() });
  const { store } = presentation;
  const revision = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const projected = projectPageDetailPresentation(store, revision, canonical);
  useLayoutEffect(() => {
    if (projected.renderToken !== null) store.markRendered(projected.renderToken);
  }, [store, projected.renderToken]);
  useEffect(() => store.dispose, [store]);
  return { detail: projected.model, store };
}
