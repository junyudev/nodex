import type { BlockPropertyFieldMutationV2 } from "../../shared/block-property-mutations-v2";
import type { DatabaseApplyOperationV2 } from "../../shared/database-module-v2";
import { isDatabaseDefinitionOperation } from "./database-definition-projection";
import type { DatabaseValueIntent } from "./database-view-operation-projection";
import { LocalRevisionChain } from "./local-revision-chain";
import type { ProvisionalDatabasePage } from "./provisional-database-page";
import type { ReceiptObservedOperation } from "./receipt-fenced-optimistic-journal";

/** The Database operations and intrinsic Page Properties one edit writes. */
export interface LocalDatabaseWrites {
  readonly operations: readonly DatabaseApplyOperationV2[];
  readonly fields: readonly BlockPropertyFieldMutationV2[];
}

export type LocalDatabaseChange =
  | ({
      readonly kind: "write";
      /** Values the gesture knows its operations write without spelling them out. */
      readonly impliedValues?: readonly DatabaseValueIntent[];
    } & LocalDatabaseWrites)
  | { readonly kind: "create_page"; readonly page: ProvisionalDatabasePage }
  | { readonly kind: "remove_pages"; readonly pageIds: readonly string[] };

/** One edit made in this window. Its operation identity fixes its change. */
export interface LocalDatabaseEdit {
  readonly operationId: string;
  readonly storeEpoch: string;
  readonly change: LocalDatabaseChange;
}

export interface LocalDatabaseEditReceipt {
  readonly storeEpoch: string;
  readonly commitSeq: number;
  readonly committedRevisions: Readonly<Record<string, number>>;
  /** The membership Core gave a Page this edit created. */
  readonly createdMembership?: {
    readonly dataSourceId: string;
    readonly pageId: string;
    readonly membershipId: string;
  };
}

/** What an edit changes about a Database itself: its Views, Properties, options or Page layout. */
export interface LocalDatabaseDefinitionWrite {
  readonly storeEpoch: string;
  readonly operations: readonly DatabaseApplyOperationV2[];
  /** Null until Core confirms the write. */
  readonly receipt: LocalDatabaseEditReceipt | null;
}

export type LocalDatabaseEditObserver = ReceiptObservedOperation<LocalDatabaseEditReceipt>;

/** A surface that shows Database content, such as an open Page, a Board or a List. */
export interface LocalDatabaseEditParticipant {
  /**
   * Shows an edit made anywhere in this window. Null when the surface shows
   * nothing the edit changes, or its canonical data already covers `receipt`.
   */
  readonly observe: (
    edit: LocalDatabaseEdit,
    receipt: LocalDatabaseEditReceipt | null,
  ) => LocalDatabaseEditObserver | null;
  /** The membership this surface knows for a Page, which addresses its values' revisions. */
  readonly membershipOf?: (dataSourceId: string, pageId: string) => string | undefined;
}

export interface LocalDatabaseEditSubmission<Result> {
  /** Runs in the edit's turn, once every earlier edit of this window has settled. */
  readonly prepare?: (
    operations: readonly DatabaseApplyOperationV2[],
    preceding: LocalDatabaseEditReceipt | null,
  ) => Promise<readonly DatabaseApplyOperationV2[]>;
  readonly send: (writes: LocalDatabaseWrites) => Promise<Result>;
  /** Null when the command settled without committing this edit. */
  readonly receiptOf: (result: Result) => LocalDatabaseEditReceipt | null;
  /** Whether a failure leaves the commit unconfirmed instead of refused. */
  readonly isUnconfirmed: (error: unknown) => boolean;
}

interface TrackedEdit {
  readonly edit: LocalDatabaseEdit;
  phase: "admitted" | "submitted" | "unconfirmed" | "acknowledged";
  /** Nobody can confirm the edit any more, so an unconfirmed ending takes it back. */
  forsaken: boolean;
  /** Memberships known when the edit was made. The surface that knew them may close first. */
  readonly memberships: ReadonlyMap<string, string>;
  sent: LocalDatabaseWrites | null;
  receipt: LocalDatabaseEditReceipt | null;
  readonly observers: Map<LocalDatabaseEditParticipant, LocalDatabaseEditObserver>;
}

const membershipKey = (dataSourceId: string, pageId: string): string =>
  `${dataSourceId}\0${pageId}`;

const NO_WRITES: LocalDatabaseWrites = { operations: [], fields: [] };

const definitionOperationsOf = (edit: LocalDatabaseEdit): readonly DatabaseApplyOperationV2[] =>
  edit.change.kind === "write" ? edit.change.operations.filter(isDatabaseDefinitionOperation) : [];

/** Acknowledged edits a surface that opens before its data catches up still needs. */
const MAX_RETAINED_ACKNOWLEDGED_EDITS = 64;

/**
 * Every Database edit this window makes, from the gesture until Core's
 * canonical data covers it.
 *
 * An edit is announced once and shown by every open surface at once, so a Page,
 * a Board and a List never disagree about what the person just did. A surface
 * that opens later replays the edits its data does not cover yet.
 *
 * Edits are sent one at a time in the order they were submitted. That lets the
 * next one name the revision the previous one committed, so a person can keep
 * editing the same thing without waiting for a read between edits.
 */
export class LocalDatabaseEdits {
  private readonly participants = new Set<LocalDatabaseEditParticipant>();
  private readonly tracked = new Map<string, TrackedEdit>();
  private readonly revisions = new LocalRevisionChain();
  /** Memberships of Pages created here, which the surfaces show before they can read them. */
  private readonly createdMemberships = new Map<string, string>();
  private lastReceipt: LocalDatabaseEditReceipt | null = null;
  private turn: Promise<void> = Promise.resolve();
  private readonly definitionListeners = new Set<() => void>();
  private definitionWrites: readonly LocalDatabaseDefinitionWrite[] = [];

  /** Reports when `getDefinitionWrites` changes. Edits to Pages' values never do that. */
  subscribeDefinitionWrites = (listener: () => void): (() => void) => {
    this.definitionListeners.add(listener);
    return () => this.definitionListeners.delete(listener);
  };

  /**
   * This window's Database definition changes, oldest first. A surface that
   * shows a definition applies the ones its own data does not cover yet.
   */
  getDefinitionWrites = (): readonly LocalDatabaseDefinitionWrite[] => this.definitionWrites;

  attach(participant: LocalDatabaseEditParticipant): () => void {
    this.participants.add(participant);
    for (const tracked of this.tracked.values()) {
      const observer = participant.observe(tracked.edit, tracked.receipt);
      if (!observer) continue;
      tracked.observers.set(participant, observer);
      if (tracked.receipt) observer.acknowledge(tracked.receipt);
      else if (tracked.phase === "unconfirmed") observer.unknown();
    }
    return () => {
      this.participants.delete(participant);
      for (const tracked of this.tracked.values()) tracked.observers.delete(participant);
    };
  }

  /**
   * Shows an edit in every open surface before it is sent. The surface that
   * owns the gesture may pass its own observer, because it knows more about the
   * gesture than the operations say.
   */
  begin(
    edit: LocalDatabaseEdit,
    source?: {
      readonly participant: LocalDatabaseEditParticipant;
      readonly observe: () => LocalDatabaseEditObserver;
    },
  ): void {
    const existing = this.tracked.get(edit.operationId);
    if (existing && existing.phase !== "unconfirmed") return;
    const tracked: TrackedEdit = existing ?? {
      edit,
      phase: "admitted",
      forsaken: false,
      memberships: this.membershipsOf(edit),
      sent: null,
      receipt: null,
      observers: new Map(),
    };
    tracked.phase = "admitted";
    this.tracked.set(edit.operationId, tracked);
    // A retry observes again: the surface's journal keeps the original preview.
    const retried = existing ? new Set(existing.observers.keys()) : null;
    if (source) tracked.observers.set(source.participant, source.observe());
    for (const participant of this.participants) {
      if (participant === source?.participant || (retried && !retried.has(participant))) continue;
      const observer = participant.observe(tracked.edit, null);
      if (observer) tracked.observers.set(participant, observer);
    }
    this.publishDefinitionWrites(edit);
  }

  /**
   * Sends an edit in its turn, which it takes now. Nothing that happens to the
   * surface it was made in cancels it.
   */
  async submit<Result>(
    edit: LocalDatabaseEdit,
    submission: LocalDatabaseEditSubmission<Result>,
  ): Promise<Result> {
    this.begin(edit);
    const tracked = this.tracked.get(edit.operationId)!;
    tracked.phase = "submitted";
    const preceding = this.turn;
    let finishTurn = () => {};
    this.turn = new Promise((resolve) => {
      finishTurn = resolve;
    });
    await preceding;
    try {
      const result = await this.deliver(tracked, submission);
      this.settle(tracked, submission.receiptOf(result));
      return result;
    } finally {
      finishTurn();
    }
  }

  /** Takes back an edit that was shown but never submitted. */
  withdraw(operationId: string): void {
    const tracked = this.tracked.get(operationId);
    if (tracked?.phase === "admitted") this.drop(tracked);
  }

  /**
   * Gives up on confirming an edit whose commit is or becomes unconfirmed, and
   * stops showing it then. It never cancels an edit that is on its way.
   */
  forsake(operationId: string): void {
    const tracked = this.tracked.get(operationId);
    if (!tracked) return;
    tracked.forsaken = true;
    if (tracked.phase === "unconfirmed") this.drop(tracked);
  }

  reset(): void {
    this.participants.clear();
    this.tracked.clear();
    this.revisions.clear();
    this.createdMemberships.clear();
    this.lastReceipt = null;
    this.turn = Promise.resolve();
    this.definitionListeners.clear();
    this.definitionWrites = [];
  }

  private publishDefinitionWrites(changed: LocalDatabaseEdit): void {
    if (definitionOperationsOf(changed).length === 0) return;
    this.definitionWrites = [...this.tracked.values()].flatMap(({ edit, receipt }) => {
      const operations = definitionOperationsOf(edit);
      return operations.length > 0 ? [{ storeEpoch: edit.storeEpoch, operations, receipt }] : [];
    });
    for (const listener of this.definitionListeners) listener();
  }

  private async deliver<Result>(
    tracked: TrackedEdit,
    submission: LocalDatabaseEditSubmission<Result>,
  ): Promise<Result> {
    let sending = false;
    try {
      // An operation identity names one exact payload, so a retry sends it again.
      tracked.sent ??= await this.compose(tracked, submission.prepare);
      sending = true;
      return await submission.send(tracked.sent);
    } catch (error) {
      if (sending && !tracked.forsaken && submission.isUnconfirmed(error)) {
        tracked.phase = "unconfirmed";
        for (const observer of tracked.observers.values()) observer.unknown();
      } else this.drop(tracked);
      throw error;
    }
  }

  private membershipsOf({ change }: LocalDatabaseEdit): ReadonlyMap<string, string> {
    const memberships = new Map<string, string>();
    if (change.kind !== "write") return memberships;
    for (const operation of change.operations) {
      if (operation.kind !== "edit_property_values") continue;
      for (const { dataSourceId, pageId } of operation.edits) {
        const key = membershipKey(dataSourceId, pageId);
        if (memberships.has(key)) continue;
        for (const participant of this.participants) {
          const membershipId = participant.membershipOf?.(dataSourceId, pageId);
          if (!membershipId) continue;
          memberships.set(key, membershipId);
          break;
        }
      }
    }
    return memberships;
  }

  private async compose(
    { edit, memberships }: TrackedEdit,
    prepare: LocalDatabaseEditSubmission<unknown>["prepare"],
  ): Promise<LocalDatabaseWrites> {
    if (edit.change.kind !== "write") return NO_WRITES;
    const operations = this.revisions.rebaseOperations(
      edit.storeEpoch,
      edit.change.operations,
      (dataSourceId, pageId) => {
        const key = membershipKey(dataSourceId, pageId);
        return this.createdMemberships.get(key) ?? memberships.get(key);
      },
    );
    const preceding = this.lastReceipt?.storeEpoch === edit.storeEpoch ? this.lastReceipt : null;
    return {
      operations: prepare ? await prepare(operations, preceding) : operations,
      fields: this.revisions.rebaseFields(edit.storeEpoch, edit.change.fields),
    };
  }

  private settle(tracked: TrackedEdit, receipt: LocalDatabaseEditReceipt | null): void {
    if (!receipt) {
      this.drop(tracked);
      return;
    }
    this.revisions.record(receipt.storeEpoch, receipt.committedRevisions);
    this.lastReceipt = receipt;
    const { createdMembership: created } = receipt;
    if (created)
      this.createdMemberships.set(
        membershipKey(created.dataSourceId, created.pageId),
        created.membershipId,
      );
    tracked.phase = "acknowledged";
    tracked.receipt = receipt;
    for (const observer of tracked.observers.values()) observer.acknowledge(receipt);
    const acknowledged = [...this.tracked.values()].filter((item) => item.receipt !== null);
    for (const item of acknowledged.slice(0, -MAX_RETAINED_ACKNOWLEDGED_EDITS))
      this.tracked.delete(item.edit.operationId);
    this.publishDefinitionWrites(tracked.edit);
  }

  private drop(tracked: TrackedEdit): void {
    this.tracked.delete(tracked.edit.operationId);
    for (const observer of tracked.observers.values()) observer.reject();
    this.publishDefinitionWrites(tracked.edit);
  }
}

/** The one ledger every surface of this window shares. */
export const localDatabaseEdits = new LocalDatabaseEdits();

/** Whether canonical data at `cursor` already contains what `receipt` committed. */
export const coversLocalDatabaseEdit = (
  cursor: { readonly storeEpoch: string; readonly commitSeq: number },
  receipt: LocalDatabaseEditReceipt | null,
): boolean =>
  receipt !== null &&
  cursor.storeEpoch === receipt.storeEpoch &&
  cursor.commitSeq >= receipt.commitSeq;

const NO_OPERATIONS: readonly DatabaseApplyOperationV2[] = [];

/** The definition changes of this window that data read at `cursor` does not contain yet. */
export const uncoveredDefinitionOperations = (
  writes: readonly LocalDatabaseDefinitionWrite[],
  cursor: { readonly storeEpoch: string; readonly commitSeq: number } | null,
): readonly DatabaseApplyOperationV2[] => {
  if (!cursor) return NO_OPERATIONS;
  const uncovered = writes.filter(
    (write) =>
      write.storeEpoch === cursor.storeEpoch && !coversLocalDatabaseEdit(cursor, write.receipt),
  );
  return uncovered.length > 0 ? uncovered.flatMap((write) => write.operations) : NO_OPERATIONS;
};
