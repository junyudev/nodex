import { describe, expect, test, vi } from "vite-plus/test";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourcePropertyId,
} from "../../shared/database-identities";
import type { DatabaseApplyOperationV2 } from "../../shared/database-module-v2";
import {
  LocalDatabaseEdits,
  uncoveredDefinitionOperations,
  type LocalDatabaseEdit,
  type LocalDatabaseEditParticipant,
  type LocalDatabaseEditReceipt,
  type LocalDatabaseWrites,
} from "./local-database-edits";

const storeEpoch = "epoch-1";
const viewId = parseDatabaseViewId("view-1");
const dataSourceId = parseDataSourceId("source-1");
const propertyId = parseDataSourcePropertyId("p_SCORE001");

const write = (
  operationId: string,
  ...operations: DatabaseApplyOperationV2[]
): LocalDatabaseEdit => ({
  operationId,
  storeEpoch,
  change: { kind: "write", operations, fields: [] },
});
const setValue = (value: number, expectedValueRevision = 1): DatabaseApplyOperationV2 => ({
  kind: "edit_property_values",
  edits: [
    {
      pageId: "page-1",
      dataSourceId,
      propertyId,
      edit: { kind: "replace", expectedValueRevision, value: { kind: "number", value } },
    },
  ],
});
const place = (expectedPositionRevision: number): DatabaseApplyOperationV2 => ({
  kind: "position_pages",
  viewId,
  pages: [{ pageId: "page-1", expectedPositionRevision }],
});
const receipt = (
  commitSeq: number,
  committedRevisions: Readonly<Record<string, number>> = {},
): LocalDatabaseEditReceipt => ({ storeEpoch, commitSeq, committedRevisions });
const valueRevision = (revision: number, membershipId = "membership-1") => ({
  [`value:${dataSourceId}:${membershipId}:${propertyId}`]: revision,
});

/** A surface that records which edits it shows, in the order it learned of them. */
const surface = (membershipId?: string) => {
  const shown = new Map<string, "pending" | "acknowledged" | "unconfirmed">();
  const participant: LocalDatabaseEditParticipant = {
    observe: ({ operationId }) => {
      shown.set(operationId, "pending");
      return {
        acknowledge: () => void shown.set(operationId, "acknowledged"),
        unknown: () => void shown.set(operationId, "unconfirmed"),
        reject: () => void shown.delete(operationId),
      };
    },
    membershipOf: () => membershipId,
  };
  return { shown, participant };
};

const submission = (
  send: (writes: LocalDatabaseWrites) => Promise<LocalDatabaseEditReceipt | null>,
) => ({
  send,
  receiptOf: (result: LocalDatabaseEditReceipt | null) => result,
  isUnconfirmed: (error: unknown) => (error as Error).message === "Response lost",
});

describe("the window's Database edits", () => {
  test("shows an edit in every open surface at once and sends edits in the order they were made", async () => {
    const edits = new LocalDatabaseEdits();
    const [page, board] = [surface(), surface()];
    edits.attach(page.participant);
    edits.attach(board.participant);
    const sent: string[] = [];
    const answers: (() => void)[] = [];
    const submit = (operationId: string) =>
      edits.submit(
        write(operationId, setValue(1)),
        submission(async () => {
          sent.push(operationId);
          await new Promise<void>((resolve) => answers.push(resolve));
          return receipt(sent.length);
        }),
      );
    const first = submit("first");
    const second = submit("second");
    expect([...page.shown.keys()]).toEqual(["first", "second"]);
    expect([...board.shown.keys()]).toEqual(["first", "second"]);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect(sent).toEqual(["first"]);
    answers[0]!();
    await first;
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!();
    await second;
    expect(sent).toEqual(["first", "second"]);
    expect(page.shown.get("second")).toBe("acknowledged");
  });

  test("names the revision its own preceding edit committed, but never someone else's", async () => {
    const edits = new LocalDatabaseEdits();
    edits.attach(surface("membership-1").participant);
    const sent: (readonly DatabaseApplyOperationV2[])[] = [];
    const commit = (operationId: string, operations: DatabaseApplyOperationV2[], next: number) =>
      edits.submit(
        write(operationId, ...operations),
        submission(async (writes) => {
          sent.push(writes.operations);
          return receipt(next, { ...valueRevision(next), [`position:${viewId}:page-1`]: next });
        }),
      );
    await commit("first", [setValue(1), place(1)], 2);
    // Built from the same presented value and slot, whose revisions still read 1.
    await commit("second", [setValue(2), place(1)], 3);
    await commit("over-someone-else", [setValue(3, 9), place(9)], 10);
    expect(sent).toEqual([
      [setValue(1), place(1)],
      [setValue(2, 2), place(2)],
      [setValue(3, 9), place(9)],
    ]);
  });

  test("addresses a Page created here by the membership Core gave it", async () => {
    const edits = new LocalDatabaseEdits();
    // The View shows the Page before it can read its real membership.
    edits.attach(surface("provisional").participant);
    await edits.submit(
      { operationId: "create", storeEpoch, change: { kind: "remove_pages", pageIds: [] } },
      submission(async () => ({
        ...receipt(1),
        createdMembership: { dataSourceId, pageId: "page-1", membershipId: "membership-1" },
      })),
    );
    await edits.submit(
      write("first", setValue(1)),
      submission(async () => receipt(2, valueRevision(2))),
    );
    const send = vi.fn(async () => receipt(3));
    await edits.submit(write("second", setValue(2)), submission(send));
    expect(send).toHaveBeenCalledWith({ operations: [setValue(2, 2)], fields: [] });
  });

  test("keeps an unconfirmed edit on screen and retries exactly what it sent", async () => {
    const edits = new LocalDatabaseEdits();
    const board = surface("membership-1");
    edits.attach(board.participant);
    const edit = write("uncertain", setValue(1));
    const lost = vi.fn(async (_writes: LocalDatabaseWrites): Promise<LocalDatabaseEditReceipt> => {
      throw new Error("Response lost");
    });
    await expect(edits.submit(edit, submission(lost))).rejects.toThrow("Response lost");
    expect(board.shown.get("uncertain")).toBe("unconfirmed");
    // Another edit moves the revision on. Core still recognizes only the original payload.
    await edits.submit(
      write("other", setValue(5)),
      submission(async () => receipt(2, valueRevision(2))),
    );
    const retry = vi.fn(async (_writes: LocalDatabaseWrites) => receipt(1));
    await edits.submit(edit, submission(retry));
    expect(retry.mock.calls[0]![0]).toBe(lost.mock.calls[0]![0]);
    expect(board.shown.get("uncertain")).toBe("acknowledged");
  });

  test("takes back an edit Core refuses and lets the next one through", async () => {
    const edits = new LocalDatabaseEdits();
    const board = surface();
    edits.attach(board.participant);
    const refused = edits.submit(
      write("refused", setValue(1)),
      submission(async () => {
        throw new Error("Refused");
      }),
    );
    const next = edits.submit(
      write("next", setValue(2)),
      submission(async () => receipt(1)),
    );
    await expect(refused).rejects.toThrow("Refused");
    await next;
    expect([...board.shown]).toEqual([["next", "acknowledged"]]);
  });

  test("withdraws only an edit that was never submitted", async () => {
    const edits = new LocalDatabaseEdits();
    const board = surface();
    edits.attach(board.participant);
    edits.begin(write("shown", setValue(1)));
    edits.withdraw("shown");
    expect(board.shown.size).toBe(0);
    const submit = (operationId: string) =>
      edits.submit(
        write(operationId, setValue(1)),
        submission(async () => receipt(1)),
      );
    const sending = [submit("sent"), submit("waiting")];
    edits.withdraw("waiting");
    await Promise.all(sending);
    expect(board.shown.get("waiting")).toBe("acknowledged");
  });

  test("keeps an edit nobody can confirm any more until its commit ends unconfirmed", async () => {
    const edits = new LocalDatabaseEdits();
    const board = surface();
    edits.attach(board.participant);
    const committed = edits.submit(
      write("committed", setValue(1)),
      submission(async () => receipt(1)),
    );
    const lost = edits.submit(
      write("lost", setValue(1)),
      submission(async () => {
        throw new Error("Response lost");
      }),
    );
    edits.forsake("committed");
    edits.forsake("lost");
    expect([...board.shown.keys()]).toEqual(["committed", "lost"]);
    await committed;
    await expect(lost).rejects.toThrow("Response lost");
    expect([...board.shown]).toEqual([["committed", "acknowledged"]]);
  });

  test("still names its preceding edit's revision after the surface they were made on closes", async () => {
    const edits = new LocalDatabaseEdits();
    const close = edits.attach(surface("membership-1").participant);
    const send = vi.fn(async (_writes: LocalDatabaseWrites) => receipt(3));
    const first = edits.submit(
      write("first", setValue(1)),
      submission(async () => receipt(2, valueRevision(2))),
    );
    const second = edits.submit(write("second", setValue(2)), submission(send));
    close();
    await Promise.all([first, second]);
    expect(send.mock.calls[0]![0].operations).toEqual([setValue(2, 2)]);
  });

  test("a surface that opens later shows the edits its data may not have yet", async () => {
    const edits = new LocalDatabaseEdits();
    await edits.submit(
      write("committed", setValue(1)),
      submission(async () => receipt(7)),
    );
    edits.begin(write("pending", setValue(2)));
    const late = surface();
    const asked: [string, number | null][] = [];
    const detach = edits.attach({
      observe: (edit, committed) => {
        asked.push([edit.operationId, committed?.commitSeq ?? null]);
        return late.participant.observe(edit, committed);
      },
    });
    expect(asked).toEqual([
      ["committed", 7],
      ["pending", null],
    ]);
    expect([...late.shown]).toEqual([
      ["committed", "acknowledged"],
      ["pending", "pending"],
    ]);
    detach();
    edits.withdraw("pending");
    expect(late.shown.get("pending")).toBe("pending");
  });

  test("publishes definition changes apart from value edits, until a read contains them", async () => {
    const edits = new LocalDatabaseEdits();
    const published = vi.fn();
    edits.subscribeDefinitionWrites(published);
    const layout = (next: "board" | "list"): DatabaseApplyOperationV2 => ({
      kind: "change_view_layout",
      databaseId: parseDatabaseId("database-1"),
      viewId,
      expectedRevision: 4,
      layout: next,
    });
    const sent: (readonly DatabaseApplyOperationV2[])[] = [];
    const commit = (operationId: string, operation: DatabaseApplyOperationV2, revision: number) =>
      edits.submit(
        write(operationId, operation, setValue(1)),
        submission(async ({ operations }) => {
          sent.push(operations.slice(0, 1));
          return receipt(revision, { [`view:${viewId}`]: revision });
        }),
      );
    const shownAt = (commitSeq: number, epoch = storeEpoch) =>
      uncoveredDefinitionOperations(edits.getDefinitionWrites(), { storeEpoch: epoch, commitSeq });

    // Both are built from settings on screen, which still carry the old revision.
    const first = commit("first", layout("board"), 5);
    const second = commit("second", layout("list"), 6);
    expect(shownAt(4)).toEqual([layout("board"), layout("list")]);
    expect(shownAt(4, "another-epoch")).toEqual([]);
    await Promise.all([first, second]);
    expect(sent).toEqual([[layout("board")], [{ ...layout("list"), expectedRevision: 5 }]]);
    expect(shownAt(5)).toEqual([layout("list")]);
    expect(shownAt(6)).toEqual([]);

    const seen = published.mock.calls.length;
    await edits.submit(
      write("value", setValue(2)),
      submission(async () => receipt(7)),
    );
    expect(published).toHaveBeenCalledTimes(seen);
  });
});
