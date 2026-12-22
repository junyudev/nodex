import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { stableStringifyDatabaseJson } from "../../shared/database-kernel";
import type { LibraryPageDetail, PageIntrinsicProperty } from "../../shared/page-detail";
import {
  canPresentDatabaseValueIntent,
  databaseIntentKeys,
  databaseValueIntentPostImage,
  parseDatabaseOperationIntents,
  type DatabaseValueIntent,
} from "./database-view-operation-projection";
import {
  coversLocalDatabaseEdit,
  localDatabaseEdits,
  type LocalDatabaseChange,
  type LocalDatabaseEdit,
  type LocalDatabaseEditParticipant,
  type LocalDatabaseEditReceipt,
  type LocalDatabaseWrites,
} from "./local-database-edits";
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

/** The values one edit writes, shown on the Page before Core confirms them. */
export interface PageDetailPreview {
  readonly pageId: string;
  readonly storeEpoch: string;
  readonly membershipId: string | null;
  readonly values: readonly DatabaseValueIntent[];
  readonly intrinsic: readonly {
    readonly key: string;
    readonly value: PageIntrinsicProperty["value"];
  }[];
}

const sameJson = (left: unknown, right: unknown): boolean =>
  stableStringifyDatabaseJson(left) === stableStringifyDatabaseJson(right);

/**
 * What an edit made anywhere in this window changes on this Page, for the
 * writes whose result the Page alone predicts. Relation edits are left to Core.
 */
export function previewPageDetailChange(
  detail: LibraryPageDetail,
  change: LocalDatabaseChange,
): PageDetailPreview | null {
  if (change.kind !== "write") return null;
  const { pageId } = detail.page;
  const context = detail.dataSourceContext;
  const values =
    context.kind === "member"
      ? parseDatabaseOperationIntents(
          change.operations,
          () => [{ pageId, dataSourceId: context.dataSource.dataSourceId, values: context.values }],
          change.impliedValues,
        ).values.filter(
          (intent) =>
            intent.pageId === pageId &&
            intent.dataSourceId === context.dataSource.dataSourceId &&
            canPresentDatabaseValueIntent(
              context.properties.find((property) => property.propertyId === intent.propertyId),
              intent,
              false,
            ),
        )
      : [];
  const intrinsic = change.fields.flatMap((field) =>
    field.blockId === pageId ? [{ key: field.propertyKey, value: field.value }] : [],
  );
  if (values.length === 0 && intrinsic.length === 0) return null;
  return {
    pageId,
    storeEpoch: detail.storeEpoch,
    membershipId: context.kind === "member" ? context.membership.membershipId : null,
    values,
    intrinsic,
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
  if (context.kind === "member" && context.membership.membershipId === preview.membershipId) {
    let values: Record<string, (typeof context.values)[string]> | null = null;
    for (const intent of preview.values) {
      if (context.dataSource.dataSourceId !== intent.dataSourceId) continue;
      const property = context.properties.find(
        (candidate) => candidate.propertyId === intent.propertyId,
      );
      if (!property) continue;
      const current = (values ?? context.values)[intent.propertyId];
      const committed =
        committedRevisions[
          `value:${intent.dataSourceId}:${preview.membershipId}:${intent.propertyId}`
        ];
      if (committed !== undefined && current && current.revision >= committed) continue;
      const revision = committed ?? current?.revision ?? 0;
      const value = databaseValueIntentPostImage(intent, current?.value);
      if (current && current.revision === revision && sameJson(current.value, value)) continue;
      values ??= { ...context.values };
      values[intent.propertyId] = {
        propertyId: property.propertyId,
        valueType: property.valueType,
        value,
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

/**
 * Owns what one Page Stage shows of its Page's metadata. An edit made anywhere in this window
 * shows at once and stays shown until the Page detail read reaches its commit; a rejected edit
 * returns to what Core has. The Stage's own edits compile against the detail it shows.
 */
export class PageDetailPresentationStore {
  constructor(private readonly dependencies?: PageDetailMetadataRuntimeDependencies) {}

  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private canonical: LibraryPageDetail | null = null;
  private presented: LibraryPageDetail | null = null;
  private readonly journal = new ReceiptFencedOptimisticJournal<LibraryPageDetail>({
    onChange: () => {
      this.revision += 1;
      for (const listener of [...this.listeners]) listener();
    },
  });
  private readonly participant: LocalDatabaseEditParticipant = {
    observe: (edit, receipt) => {
      const { canonical } = this;
      if (
        !canonical ||
        edit.storeEpoch !== canonical.storeEpoch ||
        coversLocalDatabaseEdit(canonical, receipt)
      )
        return null;
      const preview = previewPageDetailChange(canonical, edit.change);
      return preview && this.observe(edit, preview);
    },
    membershipOf: (dataSourceId, pageId) => {
      const context = this.canonical?.dataSourceContext;
      return this.canonical?.page.pageId === pageId &&
        context?.kind === "member" &&
        context.dataSource.dataSourceId === dataSourceId
        ? context.membership.membershipId
        : undefined;
    },
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = (): number => this.revision;
  markRendered = (token: number): void => this.journal.markRendered(token);
  attach = (): (() => void) => {
    const release = localDatabaseEdits.attach(this.participant);
    return () => {
      release();
      this.journal.revoke("authority_revoked");
    };
  };

  project(canonical: LibraryPageDetail) {
    const projected = this.journal.project(canonical, {
      storeEpoch: canonical.storeEpoch,
      commitSeq: canonical.commitSeq,
    });
    this.canonical = canonical;
    this.presented = projected.model;
    return projected;
  }

  updateMetadata = (input: MetadataEdit): Promise<PageStageMetadataMutationResult> =>
    this.submit(
      input,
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
      input,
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
    { pageId, operationId }: { readonly pageId: string; readonly operationId: string },
    compile: (detail: LibraryPageDetail) => LocalDatabaseWrites,
    commit: (detail: LibraryPageDetail | null) => Promise<PageDetailMetadataMutationEnvelope>,
  ): Promise<PageStageMetadataMutationResult> {
    const detail = this.presented?.page.pageId === pageId ? this.presented : null;
    if (detail) {
      try {
        localDatabaseEdits.begin({
          operationId,
          storeEpoch: detail.storeEpoch,
          change: { kind: "write", ...compile(detail) },
        });
      } catch {
        // The commit compiles again and reports the same failure as its result.
      }
    }
    try {
      return (await commit(detail)).result;
    } finally {
      localDatabaseEdits.withdraw(operationId);
    }
  }

  private observe(edit: LocalDatabaseEdit, preview: PageDetailPreview) {
    let committedRevisions: Readonly<Record<string, number>> = {};
    const values = databaseIntentKeys(preview.values, []);
    const intrinsic = preview.intrinsic.map((field) => `intrinsic:${field.key}`);
    return this.journal.beginObserved<LocalDatabaseEditReceipt>({
      operationIdentity: edit.operationId,
      conflictKeys: [...values.conflictKeys, ...intrinsic],
      overwrites: [...values.overwrites, ...intrinsic],
      apply: (canonical) => applyPageDetailPreview(canonical, preview, committedRevisions),
      presented: true,
      getCommitCursor: (receipt) => {
        committedRevisions = receipt.committedRevisions;
        return { storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq };
      },
      // The commit's cursor alone retires the preview: a later write may have replaced its value.
      isCommitMaterialized: () => true,
    });
  }
}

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
  // A Page that opens over an older detail shows this window's edits as soon as it has one.
  const loaded = canonical !== undefined;
  useLayoutEffect(() => (loaded ? store.attach() : undefined), [loaded, store]);
  return { detail: projected.model, store };
}
