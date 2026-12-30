import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert } from "@effect/vitest";
import {
  ProviderDriverKind,
  type OrchestrationV2StoredEvent,
  type ProviderReplayEntry,
  type ProviderReplayTranscript,
} from "@nodex/runtime-contracts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@nodex/provider-testing/replayTranscript";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";

import {
  corpusMarkdown,
  corpusStreamChunks,
  RUNTIME_CORPORA,
  runtimeCorpusManifest,
} from "../../../../../scripts/scenarios/runtime/corpora/runtime-corpora.ts";
import { createAgentRuntimeFrameDecoder } from "../../../../../src/main/platform/node/agent-runtime-framing.ts";
import {
  classifyRuntimeFrame,
  createRuntimeWorkLedger,
  runtimeWorkTotal,
  type RuntimeWorkLedger,
} from "../../../../../src/shared/diagnostics/runtime-work.ts";
import { CodexOrchestratorReplayHarness } from "../Adapters/CodexAdapterV2.testkit.ts";
import { encodeJsonLine } from "../../nodex/JsonLines.ts";
import { makeObservedEventDelivery } from "../../nodex/ObservedEvents.ts";
import { splitBufferedAssistantText } from "../assistantStreaming.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import {
  CODEX_MODEL_SELECTION,
  materializeFixtureInput,
  SIMPLE_PROMPT,
} from "./fixtures/shared.ts";
import type { OrchestratorV2ScenarioStep } from "./OrchestratorScenario.ts";
import { runOrchestratorV2ProviderReplayScenario } from "./ProviderReplayHarness.ts";
import { materializeReplayMessageIdentities } from "./ReplayMessageIdentities.ts";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

/**
 * Bytes the Runtime sends Main for one observer while the `stream-steady` corpus streams: a
 * 128 KiB reasoning item, then a 32 KiB reply, each at about 1 KiB/s through the real Codex
 * Adapter, its text coalescer, paragraph streaming and the observer's own delivery, on a test
 * clock. Main's frame decoder counts every frame as Main receives it, by phase: reasoning until
 * the reply begins, then the reply.
 *
 * A transcript subscription, as every window's transcript is, receives a live item's next version
 * as a patch, so its text crosses once: one whole first version, then each update's fields and
 * appended text. Whole-event observers receive the durable appended suffix. Temporary triggers
 * count actual stored payload bytes and projection rows without timing the writer.
 */
const TRANSCRIPT_BASELINE = {
  reasoning: { frames: 336, bytes: 288_848 },
  assistant: { frames: 93, bytes: 95_418 },
} as const;
const WHOLE_EVENT_BASELINE = {
  reasoning: { frames: 336, bytes: 21_837_337 },
  assistant: { frames: 94, bytes: 1_604_566 },
} as const;
/**
 * Event-loop turns decide which of two neighbouring updates carries a paragraph, so a replay may
 * send a few updates more than the measured one. Their text still crosses once.
 */
const REPLAY_FRAME_JITTER = 4;
/**
 * Paced text is stored within the Adapter's 50 ms flush, the 400 ms paragraph window and the frames
 * that carry both timers forward. The replay checks this often that the store kept up.
 */
const STORED_WITHIN_MS = 1_000;
/** The Runtime records a node only when it changes, not each time a provider republishes it. */
const MAX_NODE_UPDATES_PER_PHASE = 4;
/**
 * What one patch frame may add beyond the text it appends: its envelope, item id, offset and
 * changed status fields. Measured at about 355 B on this corpus.
 */
const PATCH_OVERHEAD_BYTES = 400;
/** Main names each observation by its request's UUID, so frames carry one of this length. */
const SUBSCRIPTION_IDS: Readonly<Record<"transcript" | "events", string>> = {
  transcript: "00000000-0000-4000-8000-000000000001",
  events: "00000000-0000-4000-8000-000000000002",
};

const corpus = RUNTIME_CORPORA["stream-steady"];
const manifest = runtimeCorpusManifest(corpus);
const stream = corpus.stream!;
export const STEADY_REASONING_BYTES = manifest.streamReasoningBytes;
const reasoningItem = stream.items.find((item) => item.kind === "reasoning")!;
const assistantItem = stream.items.find((item) => item.kind === "assistant")!;
const REASONING_ID = "rs_stream_steady";

interface StoredText {
  readonly itemType: "reasoning" | "assistant_message";
  readonly length: number;
}

/** For each paced chunk, the text the store must hold first: checked once per `STORED_WITHIN_MS`. */
function storedTextBefore(
  itemType: StoredText["itemType"],
  chunks: readonly string[],
  intervalMs: number,
): Array<StoredText | undefined> {
  const lag = Math.ceil(STORED_WITHIN_MS / intervalMs);
  return chunks.map((_, index) =>
    index < lag || index % lag !== 0
      ? undefined
      : {
          itemType,
          // An unfinished paragraph stays buffered, so only complete ones are due.
          length: splitBufferedAssistantText(chunks.slice(0, index - lag).join("")).ready.length,
        },
  );
}

type Frame = { readonly method?: string; readonly params?: Record<string, unknown> };
const frameOf = (entry: ProviderReplayEntry): Frame =>
  "frame" in entry && typeof entry.frame === "object" && entry.frame !== null
    ? (entry.frame as Frame)
    : {};

/** The recorded one-turn Codex transcript with the corpus streamed into its turn. */
function streamSteadyReplay(
  recorded: ProviderReplayTranscript,
  replayStream: typeof stream,
  reasoning: typeof reasoningItem,
) {
  const entries = [...recorded.entries];
  const started = entries.findIndex(
    (entry) =>
      entry.type === "emit_inbound" &&
      frameOf(entry).method === "item/started" &&
      (frameOf(entry).params?.item as { type?: string } | undefined)?.type === "agentMessage",
  );
  const startedParams = frameOf(entries[started]!).params!;
  const identity = { threadId: startedParams.threadId, turnId: startedParams.turnId };
  const assistantId = (startedParams.item as { id: string }).id;
  const inbound = (label: string, method: string, params: object, afterMs?: number) =>
    ({
      type: "emit_inbound",
      label,
      frame: { method, params },
      ...(afterMs === undefined ? {} : { afterMs }),
    }) as ProviderReplayEntry;
  const storedBefore = new Map<ProviderReplayEntry, StoredText>();
  const pacedDeltas = (
    itemType: StoredText["itemType"],
    item: typeof reasoningItem,
    frame: (delta: string) => ProviderReplayEntry,
  ) => {
    const chunks = corpusStreamChunks(replayStream, item);
    const due = storedTextBefore(itemType, chunks, replayStream.intervalMs);
    return chunks.map((delta, index) => {
      const entry = frame(delta);
      const stored = due[index];
      if (stored !== undefined) storedBefore.set(entry, stored);
      return entry;
    });
  };
  const reasoningFrames = [
    inbound("item/started", "item/started", {
      ...identity,
      item: { type: "reasoning", id: REASONING_ID, summary: [], content: [] },
    }),
    inbound("item/reasoning/summaryPartAdded", "item/reasoning/summaryPartAdded", {
      ...identity,
      itemId: REASONING_ID,
      summaryIndex: 0,
    }),
    ...pacedDeltas("reasoning", reasoning, (delta) =>
      inbound(
        "item/reasoning/summaryTextDelta",
        "item/reasoning/summaryTextDelta",
        { ...identity, itemId: REASONING_ID, delta, summaryIndex: 0 },
        replayStream.intervalMs,
      ),
    ),
    inbound("item/completed", "item/completed", {
      ...identity,
      item: { type: "reasoning", id: REASONING_ID, summary: [reasoning.text], content: [] },
    }),
  ];
  const deltas = pacedDeltas("assistant_message", assistantItem, (delta) =>
    inbound(
      "item/agentMessage/delta",
      "item/agentMessage/delta",
      { ...identity, itemId: assistantId, delta },
      replayStream.intervalMs,
    ),
  );
  const withFinalText = (entry: ProviderReplayEntry): ProviderReplayEntry => {
    const frame = frameOf(entry);
    if (entry.type !== "emit_inbound") return entry;
    const replaceText = (item: unknown) =>
      (item as { id?: string }).id === assistantId
        ? { ...(item as object), text: assistantItem.text }
        : item;
    if (frame.method === "item/completed")
      return {
        ...entry,
        frame: { ...frame, params: { ...frame.params, item: replaceText(frame.params?.item) } },
      };
    if (frame.method === "turn/completed") {
      const turn = frame.params?.turn as { items: unknown[] };
      return {
        ...entry,
        frame: {
          ...frame,
          params: { ...frame.params, turn: { ...turn, items: turn.items.map(replaceText) } },
        },
      };
    }
    return entry;
  };
  const rest = entries
    .slice(started + 1)
    .filter((entry) => frameOf(entry).method !== "item/agentMessage/delta");
  // Drive only the delay before each frame. Once all paced frames are released,
  // the Run can finish its workspace I/O with the clock held at the end of the stream.
  const pacedEntries = [
    ...entries.slice(0, started),
    ...reasoningFrames,
    entries[started]!,
    ...deltas,
    ...rest,
  ]
    .map(withFinalText)
    .map((entry, index) => {
      if (entry.type !== "emit_inbound" || entry.afterMs === undefined || entry.afterMs <= 0) {
        return { entry };
      }
      const { afterMs, ...frame } = entry;
      const label = `stream-steady/frame-${index}`;
      const afterStoredText = storedBefore.get(entry);
      return {
        entry: { ...frame, label },
        step: {
          type: "release_replay_gate",
          label,
          advanceClockBy: afterMs,
          ...(afterStoredText === undefined ? {} : { afterStoredText }),
        } as const,
      };
    });
  return {
    transcript: {
      ...recorded,
      scenario: "stream_steady",
      entries: pacedEntries.map(({ entry }) => entry),
    },
    clockSteps: pacedEntries.flatMap(({ step }) => (step === undefined ? [] : [step])),
  };
}

interface DatabaseMeasurement {
  readonly events: ReadonlyArray<{ sequence: number; bytes: number }>;
  readonly projections: ReadonlyArray<{
    sequence: number;
    name: string;
    bytes: number;
    rows: number;
  }>;
  readonly walFrames: number | null;
}

function measureDatabase(reasoningBytes: number) {
  const probeDir = process.env.NODEX_STREAM_WORK_PROBE_DIR;
  const dbPath = probeDir === undefined ? undefined : join(probeDir, `reason-${reasoningBytes}.db`);
  const base =
    dbPath === undefined
      ? SqlitePersistence.layerMemory
      : // One connection and no search indexer: another connection's checkpoints would reset the WAL.
        SqlitePersistence.layerFromPathWithoutSearch(dbPath);
  let result: DatabaseMeasurement | undefined;
  const read = () => {
    if (result === undefined) throw new Error("Stream writer closed without its counters.");
    return result;
  };
  const layer = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (dbPath !== undefined) {
        yield* sql`PRAGMA wal_autocheckpoint = 0`;
        yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      }
      yield* sql`CREATE TEMP TABLE stream_work (sequence INTEGER, name TEXT, bytes INTEGER)`;
      const tables = yield* sql<{ name: string }>`SELECT name FROM sqlite_schema
      WHERE type = 'table' AND name GLOB 'orchestration_v2_projection_*'`;
      for (const { name } of tables) {
        const columns = yield* sql.unsafe<{ name: string }>(`PRAGMA table_info("${name}")`);
        const bytes = columns
          .map(
            ({ name }) => `CASE WHEN typeof(NEW."${name}") IN ('text','blob')
        THEN length(CAST(NEW."${name}" AS BLOB)) ELSE 0 END`,
          )
          .join(" + ");
        for (const op of ["INSERT", "UPDATE"]) {
          yield* sql.unsafe(`CREATE TEMP TRIGGER "${name}_stream_${op}" AFTER ${op} ON main."${name}"
          BEGIN INSERT INTO stream_work VALUES (
            (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events), '${name}', ${bytes}
          ); END`);
        }
      }
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const events = yield* sql<{ sequence: number; bytes: number }>`
        SELECT sequence, length(CAST(payload_json AS BLOB)) AS bytes FROM orchestration_events`;
          const projections = yield* sql<{
            sequence: number;
            name: string;
            bytes: number;
            rows: number;
          }>`
        SELECT sequence, name, SUM(bytes) AS bytes, COUNT(*) AS rows
        FROM stream_work GROUP BY sequence, name`;
          const pageSize =
            (yield* sql<{ page_size: number }>`PRAGMA page_size`)[0]?.page_size ?? 4096;
          const wal =
            dbPath === undefined ? undefined : statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
          result = {
            events,
            projections,
            walFrames:
              wal === undefined ? null : Math.max(0, Math.floor((wal.size - 32) / (pageSize + 24))),
          };
        }).pipe(Effect.orDie),
      );
    }),
  ).pipe(Layer.provideMerge(base));
  return { layer, read };
}

const streamSteadyEvents = (reasoningBytes: number) =>
  Effect.gen(function* () {
    const long = reasoningBytes !== manifest.streamReasoningBytes;
    const reasoning = long
      ? { ...reasoningItem, text: corpusMarkdown(7_001, reasoningBytes) }
      : reasoningItem;
    const replayStream = long ? { ...stream, chunkBytes: 128, intervalMs: 124 } : stream;
    const database = measureDatabase(reasoningBytes);
    const recorded = yield* readProviderReplayTranscript(
      new URL("./fixtures/simple/codex_transcript.ndjson", import.meta.url),
    ).pipe(Effect.provide(NodeServices.layer));
    const replay = streamSteadyReplay(recorded, replayStream, reasoning);
    const transcriptInput = materializeReplayTranscriptRuntimeInstructions(replay.transcript, {
      driver: ProviderDriverKind.make("codex"),
      model: CODEX_MODEL_SELECTION.model,
    });
    const workspace = yield* checkpointWorkspace("stream_steady");
    const materialized = yield* materializeFixtureInput({
      scenario: "stream_steady",
      fixtureInput: { steps: [{ type: "message", text: SIMPLE_PROMPT }] },
      driver: ProviderDriverKind.make("codex"),
      modelSelection: CODEX_MODEL_SELECTION,
    }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
    const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
      materializeReplayMessageIdentities(
        materializeReplayTranscriptWorkspace(transcriptInput, workspace),
        materialized.commands,
      ),
    );
    const threadId = materialized.projectionThreadIds[0]!;
    const steps = materialized.steps.flatMap((step): OrchestratorV2ScenarioStep[] =>
      step.type === "await_thread_idle" ? [...replay.clockSteps, step] : [step],
    );
    const scenario = runOrchestratorV2ProviderReplayScenario(
      {
        name: "stream_steady/codex",
        transcript,
        commands: materialized.commands,
        steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: workspace },
      },
      CodexOrchestratorReplayHarness,
      { responseStreamingMode: stream.streamingMode, databaseLayer: database.layer },
    );
    const [result, finishedAt] = yield* Effect.all([scenario, Clock.currentTimeMillis]).pipe(
      provideDeterministicTestRuntime,
    );
    const run = result.projections.get(threadId)?.runs[0];
    assert.isDefined(run);
    assert.strictEqual(run.status, "completed");
    const finalizing = result.domainEvents.findLast(
      (event) =>
        event.type === "run.updated" &&
        event.runId === run.id &&
        event.payload.status === "waiting",
    );
    assert.isDefined(finalizing);
    assert.strictEqual(
      finishedAt,
      DateTime.toEpochMillis(finalizing.occurredAt),
      "Workspace finalization must leave replay time unchanged",
    );
    return { result, threadId, workspace, reasoning, database: database.read() };
  });

const isAssistantEvent = ({ event }: OrchestrationV2StoredEvent) =>
  (event.type === "turn-item.updated" && event.payload.type === "assistant_message") ||
  (event.type === "message.updated" && event.payload.role === "assistant") ||
  (event.type === "node.updated" && event.payload.kind === "assistant_message");

type Phase = "reasoning" | "assistant";
type Delivery = "transcript" | "events";

/** Feeds one observer's notifications through Main's frame decoder, counted by phase. */
const measureObserver = (
  stored: readonly OrchestrationV2StoredEvent[],
  delivery: Delivery,
  ledger: RuntimeWorkLedger,
  workspace: string,
) =>
  Effect.gen(function* () {
    let phase: Phase = "reasoning";
    const decoder = createAgentRuntimeFrameDecoder(16 * 1024 * 1024, (frame, bytes) => {
      const described = classifyRuntimeFrame(frame);
      if (described?.kind === "event")
        ledger.record(`${delivery}:${phase}`, described.metric, bytes);
    });
    const encodedBytes = { reasoning: 0, assistant: 0 };
    const observe = makeObservedEventDelivery(
      SUBSCRIPTION_IDS[delivery],
      delivery,
      undefined,
      (encoded) => {
        encodedBytes[phase] += Buffer.byteLength(JSON.stringify(encoded));
      },
    );
    const workspaceJson = JSON.stringify(workspace).slice(1, -1);
    for (const event of stored) {
      if (isAssistantEvent(event)) phase = "assistant";
      const notification = yield* observe(event);
      // The workspace's temporary path differs between machines; a fixed one keeps bytes exact.
      if (notification !== null)
        decoder.push(
          new TextEncoder().encode(
            encodeJsonLine(notification).replaceAll(workspaceJson, "/stream-steady-workspace"),
          ),
        );
    }
    decoder.finish();
    return encodedBytes;
  });

const ITEM_TYPE: Readonly<Record<Phase, string>> = {
  reasoning: "reasoning",
  assistant: "assistant_message",
};

export const runSteadyGate = (reasoningBytes: number) =>
  Effect.gen(function* () {
    const { result, threadId, workspace, reasoning, database } =
      yield* streamSteadyEvents(reasoningBytes);
    const stored = result.storedEvents.filter((event) => event.event.threadId === threadId);
    const ledger = createRuntimeWorkLedger();
    const encoded = {
      transcript: yield* measureObserver(stored, "transcript", ledger, workspace),
      events: yield* measureObserver(stored, "events", ledger, workspace),
    };

    const finalBytes: Readonly<Record<Phase, number>> = {
      reasoning: reasoningBytes,
      assistant: manifest.streamAssistantBytes,
    };
    const measured = (delivery: Delivery, phase: Phase) => {
      const reading = ledger.read(`${delivery}:${phase}`);
      const whole = reading[`runtime.event:turn-item.updated:${ITEM_TYPE[phase]}`] ?? {
        count: 0,
        bytes: 0,
        rows: 0,
      };
      const patches = reading["runtime.event:item-patch"] ?? { count: 0, bytes: 0, rows: 0 };
      const all = runtimeWorkTotal(reading, "runtime.event:");
      return {
        frames: all.count,
        bytes: all.bytes,
        item: { whole, patches, bytes: whole.bytes + patches.bytes },
        itemRatio: (whole.bytes + patches.bytes) / finalBytes[phase],
        ratio: all.bytes / finalBytes[phase],
        encodedBytes: encoded[delivery][phase],
        reading,
      };
    };
    const transcript = {
      reasoning: measured("transcript", "reasoning"),
      assistant: measured("transcript", "assistant"),
    };
    const events = {
      reasoning: measured("events", "reasoning"),
      assistant: measured("events", "assistant"),
    };
    const assistantStart = stored.find(isAssistantEvent)?.sequence ?? Number.MAX_SAFE_INTEGER;
    const reasoningEvents = database.events.filter(({ sequence }) => sequence < assistantStart);
    const reasoningRows = database.projections.filter(({ sequence }) => sequence < assistantStart);
    const totals = {
      eventBytes: reasoningEvents.reduce((sum, row) => sum + row.bytes, 0),
      projectionBytes: reasoningRows.reduce((sum, row) => sum + row.bytes, 0),
    };
    const report = {
      reasoningBytes,
      corpus: { id: manifest.id, revision: manifest.revision, sha256: manifest.sha256 },
      ...totals,
      walFrames: database.walFrames,
      transcript,
      events,
    };
    console.info(JSON.stringify(report));
    const probeDir = process.env.NODEX_STREAM_WORK_PROBE_DIR;
    if (probeDir !== undefined)
      writeFileSync(
        join(probeDir, `reason-${reasoningBytes}.json`),
        JSON.stringify({
          ...report,
          database,
          assistantStart,
        }),
      );
    // Each path pays for the suffixes and the final full item once apiece.
    const frames = reasoningEvents.length;
    assert.isAtMost(totals.eventBytes, 2 * reasoningBytes + 768 * frames);
    assert.isAtMost(totals.projectionBytes, 2 * reasoningBytes + 5_200 * frames);
    assert.isAtMost(
      reasoningRows
        .filter((row) => row.name === "orchestration_v2_projection_nodes")
        .reduce((sum, row) => sum + row.rows, 0),
      MAX_NODE_UPDATES_PER_PHASE,
    );
    assert.isAtMost(transcript.reasoning.encodedBytes, 2 * reasoningBytes + 1_024 * frames);
    assert.isAtMost(events.reasoning.encodedBytes, 2 * reasoningBytes + 1_500 * frames);
    assert.isAbove(
      stored.filter(({ event }) => event.type === "turn-item.text-appended").length,
      2,
    );

    // The streamed text arrives whole: the final updates carry every corpus byte.
    const final = (type: "reasoning" | "assistant_message") =>
      stored
        .flatMap(({ event }) =>
          event.type === "turn-item.updated" && event.payload.type === type ? [event.payload] : [],
        )
        .at(-1);
    assert.strictEqual((final("reasoning") as { text?: string })?.text, reasoning.text);
    assert.strictEqual((final("assistant_message") as { text?: string })?.text, assistantItem.text);

    // The replayed provider exits after its last frame, so its session is released as failed.
    // The session names that failure; the stack and source paths stay in the Runtime's log.
    const failures = stored.flatMap(({ event }) =>
      event.type === "provider-session.updated" && event.payload.lastError
        ? [event.payload.lastError]
        : [],
    );
    assert.isNotEmpty(failures);
    for (const failure of failures) assert.notMatch(failure, /\n\s+at /u);

    for (const phase of ["reasoning", "assistant"] as const) {
      const { item } = transcript[phase];
      // A transcript receives one whole first version of the streamed item, then patches.
      assert.strictEqual(item.whole.count, 1);
      assert.isAbove(item.patches.count, 2);
      // Linear: each appended byte crosses once, plus a bounded envelope per patch.
      assert.isAtMost(
        item.bytes,
        item.whole.bytes + PATCH_OVERHEAD_BYTES * item.patches.count + finalBytes[phase],
      );
      assert.isAtMost(
        transcript[phase].reading["runtime.event:node.updated"]?.count ?? 0,
        MAX_NODE_UPDATES_PER_PHASE,
      );
      // Regression gates: no more frames or bytes than today's deliveries send.
      if (reasoningBytes !== manifest.streamReasoningBytes) continue;
      assert.isAtMost(
        transcript[phase].frames,
        TRANSCRIPT_BASELINE[phase].frames + REPLAY_FRAME_JITTER,
      );
      assert.isAtMost(
        transcript[phase].bytes,
        TRANSCRIPT_BASELINE[phase].bytes + REPLAY_FRAME_JITTER * PATCH_OVERHEAD_BYTES,
      );
      assert.isAtMost(
        events[phase].frames,
        WHOLE_EVENT_BASELINE[phase].frames + REPLAY_FRAME_JITTER,
      );
      assert.isAtMost(
        events[phase].bytes,
        WHOLE_EVENT_BASELINE[phase].bytes + REPLAY_FRAME_JITTER * PATCH_OVERHEAD_BYTES,
      );
    }
    return totals;
  }).pipe(Effect.scoped);
