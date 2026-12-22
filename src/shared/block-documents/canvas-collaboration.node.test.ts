import { describe, expect, test } from "vite-plus/test";
import {
  canonicalizeCanvasSceneElement,
  chooseCanvasSceneElementWinner,
  type CanvasSceneElement,
} from "./canvas-scene";
import { createUuidV7FromTimestamp } from "../uuid-v7";
import {
  assertExistingCanvasBlockId,
  assertExistingCanvasDocumentId,
  isPrimaryCanvasBlockId,
  isPrimaryCanvasDocumentId,
  primaryCanvasBlockId,
  primaryCanvasDocumentId,
} from "./canvas-document-identity";
import {
  decodeCanvasSceneMutationRequestHttp,
  decodeCanvasSceneMutationResultHttp,
  decodeCanvasSceneSseEvent,
  decodeCanvasSceneSyncRequestHttp,
  decodeCanvasSceneSyncResultHttp,
  encodeCanvasSceneMutationRequestHttp,
  encodeCanvasSceneSyncRequestHttp,
} from "./canvas-scene-http-contract";
import { committedLocalCommit } from "../testing/local-commit";
import {
  canonicalizeCanvasSceneMutationIntent,
  canonicalizeCanvasSceneMutationRequest,
  encodeCanonicalCanvasSceneMutationIntent,
  encodeCanonicalCanvasSceneMutationRequest,
} from "./canvas-scene-sync";

describe("canvas collaboration protocol model", () => {
  interface PendingMutation {
    readonly mutationId: string;
    readonly candidate: CanvasSceneElement;
  }

  const elementId = (element: CanvasSceneElement): string => String(element.id);

  const elementVersion = (element: CanvasSceneElement | undefined): number =>
    Number(element?.version ?? 0);

  const seededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return state / 0x1_0000_0000;
    };
  };

  const applyCandidate = (
    scene: Map<string, CanvasSceneElement>,
    candidate: CanvasSceneElement,
  ): boolean => {
    const id = elementId(candidate);
    const current = scene.get(id);
    const winner = current ? chooseCanvasSceneElementWinner(current, candidate) : candidate;
    if (winner === current) return false;
    scene.set(id, winner);
    return true;
  };

  const sceneEvidence = (scene: ReadonlyMap<string, CanvasSceneElement>): readonly unknown[] =>
    [...scene.values()]
      .sort((left, right) => elementId(left).localeCompare(elementId(right)))
      .map((element) => element.value);

  describe("seeded Canvas collaboration protocol model", () => {
    test.each([0x5eed_0001, 0x5eed_0002, 0x5eed_0003])(
      "converges after reorder, duplication, loss, retry, and snapshot repair (seed %i)",
      (seed) => {
        const random = seededRandom(seed);
        const server = new Map<string, CanvasSceneElement>();
        const clients = [
          new Map<string, CanvasSceneElement>(),
          new Map<string, CanvasSceneElement>(),
        ];
        const pending: PendingMutation[] = [];
        const receipts = new Map<string, CanvasSceneElement>();
        let mutationSequence = 0;
        let headSeq = 0;

        const deliver = (mutation: PendingMutation): void => {
          const receipt = receipts.get(mutation.mutationId);
          if (receipt) {
            for (const client of clients) {
              if (random() > 0.35) applyCandidate(client, receipt);
            }
            return;
          }
          const changed = applyCandidate(server, mutation.candidate);
          receipts.set(mutation.mutationId, mutation.candidate);
          if (changed) headSeq += 1;
          for (const client of clients) {
            if (random() > 0.35) applyCandidate(client, mutation.candidate);
            if (random() > 0.8) applyCandidate(client, mutation.candidate);
          }
        };

        for (let turn = 0; turn < 240; turn += 1) {
          const clientIndex = random() < 0.5 ? 0 : 1;
          const elementId = `element-${Math.floor(random() * 12)}`;
          const local = clients[clientIndex]!;
          const current = local.get(elementId);
          const version = elementVersion(current) + 1;
          mutationSequence += 1;
          const candidate = canonicalizeCanvasSceneElement({
            id: elementId,
            type: "rectangle",
            index: `a${elementId.padStart(12, "0")}`,
            version,
            versionNonce: Math.floor(random() * 1_000_000) + 1,
            isDeleted: random() < 0.08,
            x: Math.floor(random() * 2_000),
            y: clientIndex * 100 + turn,
          });
          applyCandidate(local, candidate);
          pending.push({
            mutationId: `mutation-${mutationSequence}`,
            candidate,
          });

          if (pending.length > 0 && random() > 0.25) {
            const index = Math.floor(random() * pending.length);
            const [mutation] = pending.splice(index, 1);
            if (mutation) {
              deliver(mutation);
              if (random() > 0.75) deliver(mutation);
            }
          }
          if (turn % 31 === 0) {
            for (const serverElement of server.values()) {
              for (const client of clients) applyCandidate(client, serverElement);
            }
          }
        }

        while (pending.length > 0) {
          const index = Math.floor(random() * pending.length);
          const [mutation] = pending.splice(index, 1);
          if (mutation) deliver(mutation);
        }
        for (const serverElement of server.values()) {
          for (const client of clients) applyCandidate(client, serverElement);
        }

        expect(headSeq).toBeGreaterThan(0);
        expect(receipts.size).toBe(mutationSequence);
        expect(sceneEvidence(clients[0]!)).toEqual(sceneEvidence(server));
        expect(sceneEvidence(clients[1]!)).toEqual(sceneEvidence(server));
      },
    );
  });
});

describe("canvas document identity", () => {
  const uuidV7 = createUuidV7FromTimestamp(1_785_491_085_000);

  describe("Canvas document identity", () => {
    test("accepts user UUID-v7 and deterministic primary identities", () => {
      const primaryBlockId = primaryCanvasBlockId("project:default");
      const primaryDocumentId = primaryCanvasDocumentId("project:default");

      expect(isPrimaryCanvasBlockId(primaryBlockId)).toBe(true);
      expect(isPrimaryCanvasDocumentId(primaryDocumentId)).toBe(true);
      expect(assertExistingCanvasBlockId(uuidV7)).toBe(uuidV7);
      expect(assertExistingCanvasBlockId(primaryBlockId)).toBe(primaryBlockId);
      expect(assertExistingCanvasDocumentId(uuidV7)).toBe(uuidV7);
      expect(assertExistingCanvasDocumentId(primaryDocumentId)).toBe(primaryDocumentId);
    });

    test("rejects malformed primary identities and non-v7 UUIDs", () => {
      const malformed = [
        "canvas:primary:",
        "canvas:primary: project-1",
        "canvas:primary:project-1 ",
        "canvas:primary:project-\n1",
        `canvas:primary:${"p".repeat(512)}`,
        "canvas:secondary:project-1",
      ];
      for (const value of malformed) {
        expect(isPrimaryCanvasBlockId(value)).toBe(false);
        expect(() => assertExistingCanvasBlockId(value)).toThrow("primary Canvas Block ID");
      }

      expect(isPrimaryCanvasDocumentId("document:canvas:primary:")).toBe(false);
      expect(() => assertExistingCanvasDocumentId("document:canvas:primary: project-1")).toThrow(
        "primary Canvas Document ID",
      );
      expect(() => assertExistingCanvasBlockId("550e8400-e29b-41d4-a716-446655440000")).toThrow(
        "UUID-v7",
      );
    });
  });
});

describe("Canvas scene HTTP contract", () => {
  const emptyScene = {
    kind: "canvas_scene",
    schemaVersion: 2,
    elements: [],
    appState: {},
    files: {},
    pageReferences: [],
    plainText: "",
    preview: "",
  } as const;
  test("round-trips bounded sync and mutation requests with exact route scope", () => {
    const sync = decodeCanvasSceneSyncRequestHttp(
      encodeCanvasSceneSyncRequestHttp({
        syncRequestId: "sync-1",
        routingContext: { kind: "project", projectId: "project-1" },
        documentId: "canvas-1",
        clientSessionId: "client-1",
        knownStoreEpoch: "store-1",
        knownGeneration: 1,
        knownHeadSeq: 2,
        knownSceneHash: "a".repeat(64),
      }),
      { kind: "project", projectId: "project-1" },
      "canvas-1",
    );
    expect(sync.knownHeadSeq).toBe(2);
    const mutation = decodeCanvasSceneMutationRequestHttp(
      encodeCanvasSceneMutationRequestHttp({
        mutationId: "mutation-1",
        routingContext: { kind: "project", projectId: "project-1" },
        documentId: "canvas-1",
        storeEpoch: "store-1",
        generation: 1,
        baseHeadSeq: 2,
        clientSessionId: "client-1",
        elementCandidates: [],
        appStateIntents: {},
        fileAdditions: {},
      }),
      { kind: "project", projectId: "project-1" },
      "canvas-1",
    );
    expect(mutation.mutationId).toBe("mutation-1");
  });

  test("rejects a request whose Project route does not match", () => {
    const serialized = encodeCanvasSceneSyncRequestHttp({
      syncRequestId: "sync-2",
      routingContext: { kind: "project", projectId: "project-1" },
      documentId: "canvas-1",
      clientSessionId: "client-1",
    });
    expect(() =>
      decodeCanvasSceneSyncRequestHttp(
        serialized,
        { kind: "project", projectId: "project-2" },
        "canvas-1",
      ),
    ).toThrow("does not match its route");
  });

  test("rejects malformed successful sync and mutation envelopes", () => {
    expect(() =>
      decodeCanvasSceneSyncResultHttp(
        JSON.stringify({
          ok: true,
          value: {
            kind: "snapshot",
            syncRequestId: "sync-1",
            libraryId: "library-1",
            routingContext: { kind: "project", projectId: "project-1" },
            documentId: "canvas-1",
            storeEpoch: "store-1",
            generation: 1,
            headSeq: 0,
            scene: emptyScene,
          },
        }),
      ),
    ).toThrow("sceneHash");
    expect(() =>
      decodeCanvasSceneMutationResultHttp(
        JSON.stringify({
          ok: true,
          value: {
            mutationId: "mutation-1",
            libraryId: "library-1",
            routingContext: { kind: "project", projectId: "project-1" },
            documentId: "canvas-1",
            storeEpoch: "store-1",
            generation: 1,
            baseHeadSeq: 0,
            headSeq: 1,
            duplicate: false,
            outcome: "committed",
            sceneHash: "a".repeat(64),
            changedElementIds: [],
            appliedAppStateKeys: [],
            skippedAppStateKeys: [],
            addedFileIds: [],
            removedFileIds: [],
          },
        }),
      ),
    ).toThrow();
  });

  test("rejects malformed realtime coordinates and non-commit mutation events", () => {
    expect(() =>
      decodeCanvasSceneSseEvent(
        JSON.stringify({
          type: "canvas_scene_resync_required",
          libraryId: "library-1",
          routingContext: { kind: "project", projectId: "project-1" },
          documentId: "canvas-1",
          storeEpoch: "store-1",
          generation: 1,
          headSeq: "1",
        }),
      ),
    ).toThrow("headSeq");
    const value = {
      mutationId: "mutation-1",
      libraryId: "library-1",
      routingContext: { kind: "project", projectId: "project-1" },
      documentId: "canvas-1",
      storeEpoch: "store-1",
      generation: 1,
      baseHeadSeq: 0,
      headSeq: 1,
      duplicate: false,
      outcome: "committed",
      sceneHash: "a".repeat(64),
      changedElementIds: [],
      appliedAppStateKeys: [],
      skippedAppStateKeys: [],
      addedFileIds: [],
      removedFileIds: [],
      committedAt: "2026-07-13T00:00:00.000Z",
      committedDelta: {
        elementUpdates: [],
        appState: {},
        fileAdditions: {},
        removedFileIds: [],
      },
    };
    expect(() =>
      decodeCanvasSceneMutationResultHttp(
        JSON.stringify({
          ok: true,
          value,
          localCommit: committedLocalCommit("store-1", 1),
          event: {
            type: "canvas_scene_resync_required",
            libraryId: "library-1",
            routingContext: { kind: "project", projectId: "project-1" },
            documentId: "canvas-1",
            storeEpoch: "store-1",
            generation: 1,
            headSeq: 1,
          },
        }),
      ),
    ).toThrow("must be a committed event");
  });
});

describe("canvas scene sync", () => {
  const request = () => ({
    mutationId: "mutation-1",
    routingContext: { kind: "project", projectId: "project-1" },
    documentId: "document-1",
    storeEpoch: "epoch-1",
    generation: 1,
    baseHeadSeq: 4,
    clientSessionId: "client-1",
    elementCandidates: [
      {
        id: "shape",
        type: "rectangle",
        isDeleted: false,
        version: 2,
        versionNonce: 4,
        customData: undefined,
      },
    ],
    appStateIntents: {
      gridSize: {
        expected: { kind: "absent" },
        value: { kind: "value", value: 20 },
      },
    },
    fileAdditions: {},
  });

  describe("Canvas scene sync contract", () => {
    test("canonicalizes runtime candidates and represents absence portably", () => {
      const canonical = canonicalizeCanvasSceneMutationRequest(request());
      expect(canonical.elementCandidates).toEqual([
        {
          id: "shape",
          type: "rectangle",
          isDeleted: false,
          version: 2,
          versionNonce: 4,
        },
      ]);
      expect(canonical.appStateIntents.gridSize).toEqual({
        expected: { kind: "absent" },
        value: { kind: "value", value: 20 },
      });
      expect(JSON.parse(encodeCanonicalCanvasSceneMutationRequest(canonical))).toMatchObject({
        mutationId: "mutation-1",
      });
    });

    test("canonical request encoding is independent of input object key order", () => {
      const first = canonicalizeCanvasSceneMutationRequest(request());
      const raw = request();
      const reversed = Object.fromEntries(Object.entries(raw).reverse());
      const second = canonicalizeCanvasSceneMutationRequest(reversed);
      expect(encodeCanonicalCanvasSceneMutationRequest(first)).toBe(
        encodeCanonicalCanvasSceneMutationRequest(second),
      );
    });

    test("keeps renderer delivery identity out of durable semantic intent", () => {
      const rawIntent = Object.fromEntries(
        Object.entries(request()).filter(([key]) => key !== "clientSessionId"),
      );
      const intent = canonicalizeCanvasSceneMutationIntent(rawIntent);

      expect(encodeCanonicalCanvasSceneMutationIntent(intent)).not.toContain("clientSessionId");
      expect(
        canonicalizeCanvasSceneMutationRequest({
          ...intent,
          clientSessionId: "replacement-window",
        }),
      ).toMatchObject({
        mutationId: intent.mutationId,
        clientSessionId: "replacement-window",
      });
    });

    test("rejects duplicate candidates and non-durable app state", () => {
      const duplicate = request();
      duplicate.elementCandidates.push({
        ...duplicate.elementCandidates[0]!,
        customData: undefined,
        version: 3,
      });
      expect(() => canonicalizeCanvasSceneMutationRequest(duplicate)).toThrow(
        "repeats an element id",
      );

      expect(() =>
        canonicalizeCanvasSceneMutationRequest({
          ...request(),
          appStateIntents: {
            scrollX: {
              expected: { kind: "value", value: 0 },
              value: { kind: "value", value: 1 },
            },
          },
        }),
      ).toThrow("non-durable appState key");
    });

    test("rejects ambiguous undefined instead of losing it on JSON transport", () => {
      expect(() =>
        canonicalizeCanvasSceneMutationRequest({
          ...request(),
          appStateIntents: {
            gridSize: {
              expected: undefined,
              value: { kind: "value", value: 20 },
            },
          },
        }),
      ).toThrow("expected must be an object");
    });

    test("validates app state intent values against field semantics", () => {
      expect(() =>
        canonicalizeCanvasSceneMutationRequest({
          ...request(),
          appStateIntents: {
            gridSize: {
              expected: { kind: "absent" },
              value: { kind: "value", value: 0 },
            },
          },
        }),
      ).toThrow("must be a positive number or null");
    });

    test("rejects extra contract fields", () => {
      expect(() =>
        canonicalizeCanvasSceneMutationRequest({ ...request(), authority: "yjs" }),
      ).toThrow("authority is not supported");
    });
  });
});
