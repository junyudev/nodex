/**
 * Historical name for the shared application event store.
 *
 * Owns durable append/replay access for project events and V2 agent-thread
 * events under one global sequence. It does not reduce events into read models
 * or apply command validation rules.
 *
 * Uses Effect `Context.Service` for dependency injection and exposes typed
 * persistence/decode errors for event append and replay operations.
 *
 * @module OrchestrationEventStore
 */
import {
  ApplicationEventMetadata,
  ApplicationProjectEvent,
  type ApplicationStoredEvent,
  CommandId,
  EventId,
  IsoDateTime,
  NonNegativeInt,
  ORCHESTRATION_V2_DOMAIN_EVENT_TYPES,
  OrchestrationV2DomainEventJson,
  OrchestrationV2StoredEvent,
  ProjectId,
  StoredProjectIcon,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { replayAndBufferProjectedLiveEvents } from "../orchestration-v2/LiveStreamBudget.ts";
import * as PlanLiterals from "./PlanLiterals.ts";

import {
  toPersistenceDecodeError,
  toPersistenceSqlError,
  type OrchestrationEventStoreError,
} from "./Errors.ts";

/** Metadata row holding the newest sequence the event log no longer guarantees to contain. */
export const EVENT_LOG_PRUNED_THROUGH = "event-log-pruned-through";
/** Metadata row holding the head recorded by the last pass; the next pass prunes through it. */
export const EVENT_LOG_PRUNE_MARK = "event-log-prune-mark";

/** A project event before the store assigns its sequence. */
export type UnsequencedProjectEvent = ApplicationProjectEvent extends infer Event
  ? Event extends ApplicationProjectEvent
    ? Omit<Event, "sequence">
    : never
  : never;

/** The next sequence of the log, once an append in this transaction has read it. */
export interface LogSequences {
  next: number | undefined;
}

/** Reads `LogSequences.next`, for a transaction that reads other things in the same trip. */
export const nextSequenceSql = (sql: SqlClient.SqlClient) => sql`(1 + MAX(
  COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'), 0),
  COALESCE((SELECT MAX(sequence) FROM orchestration_events), 0)
))`;

/**
 * Provided by a write transaction, so its appends read where the log ends once and number their
 * events from there. An insert that returns nothing can then travel with the writes after it. The
 * transaction holds the only writer; a savepoint that rolls back restores `next` as it was.
 */
export const TransactionSequences = Context.Reference<LogSequences | undefined>(
  "nodex/runtime/persistence/OrchestrationEventStore/TransactionSequences",
  { defaultValue: () => undefined },
);

/** OrchestrationEventStore - Service tag for the shared application event log. */
export class OrchestrationEventStore extends Context.Service<
  OrchestrationEventStore,
  {
    /** Append one project event to the shared application log. */
    readonly appendProjectEvent: (
      event: UnsequencedProjectEvent,
    ) => Effect.Effect<ApplicationProjectEvent, OrchestrationEventStoreError>;

    /** Append V2 agent events to the same globally ordered application log. */
    readonly appendAgentEvents: (input: {
      readonly commandId?: CommandId;
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, OrchestrationEventStoreError>;

    /**
     * Read only V2 thread events from the application log.
     *
     * Reads in fixed-size sequence pages until the filtered range is exhausted;
     * `limit` caps the total emitted events across pages.
     */
    readonly readAgentEvents: (input?: {
      readonly afterSequence?: number;
      readonly throughSequence?: number;
      readonly threadId?: ThreadId;
      readonly commandId?: CommandId;
      readonly eventType?: OrchestrationV2DomainEvent["type"];
      readonly limit?: number;
    }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestrationEventStoreError>;

    readonly latestAgentSequence: (
      threadId?: ThreadId,
    ) => Effect.Effect<number, OrchestrationEventStoreError>;

    readonly latestApplicationSequence: Effect.Effect<number, OrchestrationEventStoreError>;

    /** Replay from a cursor below this can miss pruned events; resync from a snapshot instead. */
    readonly prunedThroughSequence: Effect.Effect<number, OrchestrationEventStoreError>;

    /** Read the finite retained application-event range `(afterSequence, throughSequence]`. */
    readonly readApplicationEvents: (input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
    }) => Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError>;

    /** Publish only after the surrounding event/projection transaction commits. */
    readonly publishCommitted: (
      events: ReadonlyArray<ApplicationStoredEvent>,
    ) => Effect.Effect<void>;

    /** Race-free replay-to-live stream for project and V2 thread events. */
    readonly streamApplicationEvents: (input?: {
      readonly afterSequence?: number;
    }) => Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError>;
    /** Project transport events before bounding replay and the live tail. */
    readonly streamProjectedApplicationEvents: <A extends { readonly sequence: number }>(input: {
      readonly afterSequence?: number;
      readonly project: (event: ApplicationStoredEvent) => A;
    }) => Stream.Stream<A, OrchestrationEventStoreError>;
  }
>()("nodex/runtime/persistence/OrchestrationEventStore") {}

const encodeProjectIcon = Schema.encodeSync(StoredProjectIcon);
const decodeProjectEvent = Schema.decodeUnknownEffect(ApplicationProjectEvent);
const UnknownFromJsonString = Schema.fromJsonString(Schema.Unknown);
const EventMetadataFromJsonString = Schema.fromJsonString(ApplicationEventMetadata);
const ProjectEventType = Schema.Literals([
  "project.created",
  "project.meta-updated",
  "project.deleted",
]);
const ActorKind = Schema.Literals(["client", "server", "provider"]);

const AppendProjectEventRequestSchema = Schema.Struct({
  eventId: EventId,
  streamId: ProjectId,
  type: ProjectEventType,
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  actorKind: ActorKind,
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  payloadJson: UnknownFromJsonString,
  metadataJson: EventMetadataFromJsonString,
});

const ProjectEventPersistedRowSchema = Schema.Struct({
  sequence: NonNegativeInt,
  eventId: EventId,
  type: ProjectEventType,
  aggregateKind: Schema.Literal("project"),
  aggregateId: ProjectId,
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  payload: UnknownFromJsonString,
  metadata: EventMetadataFromJsonString,
});

const READ_PAGE_SIZE = 500;

interface ApplicationEventRow {
  readonly sequence: number;
  readonly event_id: string;
  readonly command_id: string | null;
  readonly aggregate_kind: "project" | "thread";
  readonly stream_id: string;
  readonly event_type: string;
  readonly occurred_at: string;
  readonly payload_json: string;
  readonly metadata_json: string;
  readonly application_event_version: number;
  readonly causation_event_id: string | null;
  readonly correlation_id: string | null;
}

const decodeV2EventJson = Schema.decodeUnknownEffect(OrchestrationV2DomainEventJson);
const encodeV2EventJson = Schema.encodeEffect(OrchestrationV2DomainEventJson);
const decodeV2StoredEvent = Schema.decodeUnknownEffect(OrchestrationV2StoredEvent);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function metadataForV2Event(event: OrchestrationV2DomainEvent): Record<string, unknown> {
  return {
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.nodeId === undefined ? {} : { nodeId: event.nodeId }),
    ...(event.driver === undefined ? {} : { driver: event.driver }),
    ...(event.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: event.providerInstanceId }),
    ...(event.rawEventId === undefined ? {} : { rawEventId: event.rawEventId }),
  };
}

const rowToV2StoredEvent = Effect.fn("OrchestrationEventStore.rowToV2StoredEvent")(function* (
  row: ApplicationEventRow,
) {
  const payload = yield* decodeJson(row.payload_json);
  const metadata = yield* decodeJson(row.metadata_json);
  const values =
    typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};
  const event = yield* decodeV2EventJson({
    id: row.event_id,
    threadId: row.stream_id,
    type: row.event_type,
    occurredAt: row.occurred_at,
    payload,
    ...(values.runId === undefined ? {} : { runId: values.runId }),
    ...(values.nodeId === undefined ? {} : { nodeId: values.nodeId }),
    ...(values.driver === undefined ? {} : { driver: values.driver }),
    ...(values.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: values.providerInstanceId }),
    ...(values.rawEventId === undefined ? {} : { rawEventId: values.rawEventId }),
  });
  return yield* decodeV2StoredEvent({
    sequence: row.sequence,
    commandId: row.command_id,
    event,
  });
});

const rowToProjectEvent = Effect.fn("OrchestrationEventStore.rowToProjectEvent")(function* (
  row: ApplicationEventRow,
) {
  return yield* decodeProjectEvent({
    sequence: row.sequence,
    eventId: row.event_id,
    type: row.event_type,
    aggregateKind: row.aggregate_kind,
    aggregateId: row.stream_id,
    occurredAt: row.occurred_at,
    commandId: row.command_id,
    causationEventId: row.causation_event_id,
    correlationId: row.correlation_id,
    payload: yield* decodeJson(row.payload_json),
    metadata: yield* decodeJson(row.metadata_json),
  });
});

function rowToApplicationStoredEvent(
  row: ApplicationEventRow,
): Effect.Effect<ApplicationStoredEvent, Schema.SchemaError> {
  return row.aggregate_kind === "project" ? rowToProjectEvent(row) : rowToV2StoredEvent(row);
}

function inferActorKind(event: UnsequencedProjectEvent): typeof ActorKind.Type {
  if (event.commandId !== null && event.commandId.startsWith("provider:")) {
    return "provider";
  }
  if (event.commandId !== null && event.commandId.startsWith("server:")) {
    return "server";
  }
  if (
    event.metadata.providerTurnId !== undefined ||
    event.metadata.providerItemId !== undefined ||
    event.metadata.adapterKey !== undefined
  ) {
    return "provider";
  }
  if (event.commandId === null) {
    return "server";
  }
  return "client";
}

function toPersistenceSqlOrDecodeError(sqlOperation: string, decodeOperation: string) {
  return (cause: unknown): OrchestrationEventStoreError =>
    Schema.isSchemaError(cause)
      ? toPersistenceDecodeError(decodeOperation)(cause)
      : toPersistenceSqlError(sqlOperation)(cause);
}

const makeEventStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const committedEvents = yield* PubSub.unbounded<ApplicationStoredEvent>();

  const appendProjectEventRow = SqlSchema.findOne({
    Request: AppendProjectEventRequestSchema,
    Result: ProjectEventPersistedRowSchema,
    execute: (request) =>
      sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json,
          application_event_version
        )
        VALUES (
          ${request.eventId},
          'project',
          ${request.streamId},
          COALESCE(
            (
              SELECT stream_version + 1
              FROM orchestration_events
              WHERE aggregate_kind = 'project'
                AND stream_id = ${request.streamId}
              ORDER BY stream_version DESC
              LIMIT 1
            ),
            0
          ),
          ${request.type},
          ${request.occurredAt},
          ${request.commandId},
          ${request.causationEventId},
          ${request.correlationId},
          ${request.actorKind},
          ${request.payloadJson},
          ${request.metadataJson},
          2
        )
        RETURNING
          sequence,
          event_id AS "eventId",
          event_type AS "type",
          aggregate_kind AS "aggregateKind",
          stream_id AS "aggregateId",
          occurred_at AS "occurredAt",
          command_id AS "commandId",
          causation_event_id AS "causationEventId",
          correlation_id AS "correlationId",
          payload_json AS "payload",
          metadata_json AS "metadata"
      `,
  });

  const appendProjectEvent: OrchestrationEventStore["Service"]["appendProjectEvent"] = (event) =>
    appendProjectEventRow({
      eventId: event.eventId,
      streamId: event.aggregateId,
      type: event.type,
      causationEventId: event.causationEventId,
      correlationId: event.correlationId,
      actorKind: inferActorKind(event),
      occurredAt: event.occurredAt,
      commandId: event.commandId,
      payloadJson:
        event.type === "project.deleted" || !event.payload.projectIcon
          ? event.payload
          : { ...event.payload, projectIcon: encodeProjectIcon(event.payload.projectIcon) },
      metadataJson: event.metadata,
    }).pipe(
      Effect.flatMap((row) => decodeProjectEvent(row)),
      Effect.tap((stored) =>
        Effect.map(TransactionSequences, (sequences) => {
          if (sequences !== undefined) sequences.next = stored.sequence + 1;
        }),
      ),
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "OrchestrationEventStore.appendProjectEvent:insert",
          "OrchestrationEventStore.appendProjectEvent:decode",
        ),
      ),
    );

  const readApplicationRows = (input: {
    readonly afterSequence: number;
    readonly throughSequence?: number;
    readonly threadId?: ThreadId;
    readonly commandId?: CommandId;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    readonly onlyAgentEvents?: boolean;
    readonly limit: number;
  }) =>
    sql<ApplicationEventRow>`
      SELECT
        sequence,
        event_id,
        command_id,
        aggregate_kind,
        stream_id,
        event_type,
        occurred_at,
        payload_json,
        metadata_json,
        application_event_version,
        causation_event_id,
        correlation_id
      FROM orchestration_events
      ${
        // The sequence range otherwise wins and a command or thread lookup scans
        // every V2 event, which blocks the server for seconds on large histories.
        input.commandId !== undefined
          ? sql`INDEXED BY idx_orch_events_command_id`
          : input.onlyAgentEvents !== true
            ? sql`INDEXED BY idx_orchestration_events_application_high_water`
            : input.threadId !== undefined
              ? sql`INDEXED BY idx_orchestration_events_agent_stream_sequence`
              : sql``
      }
      WHERE sequence > ${input.afterSequence}
        AND sequence <= ${input.throughSequence ?? Number.MAX_SAFE_INTEGER}
        AND (
          ${
            input.onlyAgentEvents === true
              ? sql`application_event_version = 2 AND aggregate_kind = 'thread'`
              : sql`aggregate_kind = 'project'
                    OR (application_event_version = 2 AND aggregate_kind = 'thread')`
          }
        )
        AND ${sql.and([
          ...(input.threadId === undefined ? [] : [sql`stream_id = ${input.threadId}`]),
          ...(input.commandId === undefined ? [] : [sql`command_id = ${input.commandId}`]),
          ...(input.eventType === undefined
            ? []
            : [
                sql`event_type = ${PlanLiterals.text(sql, ORCHESTRATION_V2_DOMAIN_EVENT_TYPES, input.eventType)}`,
              ]),
        ])}
      ORDER BY sequence ASC
      LIMIT ${PlanLiterals.limit(sql, input.limit)}
    `;

  const takeSequence = Effect.fnUntraced(function* (sequences: LogSequences) {
    if (sequences.next === undefined) {
      const rows = yield* sql<{ readonly next: number }>`SELECT ${nextSequenceSql(sql)} AS next`;
      sequences.next = rows[0]!.next;
    }
    return sequences.next++;
  });

  const appendAgentEvent = Effect.fnUntraced(function* (
    commandId: CommandId | null,
    event: OrchestrationV2DomainEvent,
    sequences: LogSequences,
  ) {
    const encoded = yield* encodeV2EventJson(event);
    const sequence = yield* takeSequence(sequences);
    yield* sql`
      INSERT INTO orchestration_events (
        sequence,
        event_id,
        aggregate_kind,
        stream_id,
        stream_version,
        event_type,
        occurred_at,
        command_id,
        actor_kind,
        payload_json,
        metadata_json,
        application_event_version
      )
      VALUES (
        ${sequence},
        ${event.id},
        'thread',
        ${event.threadId},
        COALESCE(
          (
            SELECT MAX(stream_version) + 1
            FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}
          ),
          0
        ),
        ${event.type},
        ${encoded.occurredAt},
        ${commandId},
        ${event.rawEventId === undefined ? "server" : "provider"},
        ${yield* encodeJson(encoded.payload)},
        ${yield* encodeJson(metadataForV2Event(event))},
        2
      )
    `;
    return yield* decodeV2StoredEvent({ sequence, commandId, event });
  });

  const appendAgentEvents: OrchestrationEventStore["Service"]["appendAgentEvents"] = (input) =>
    Effect.gen(function* () {
      if (input.events.length === 0) return [];
      const append = (sequences: LogSequences) =>
        Effect.forEach(input.events, (event) =>
          appendAgentEvent(input.commandId ?? null, event, sequences),
        );
      const sequences = yield* TransactionSequences;
      return yield* sequences === undefined
        ? sql.withTransaction(append({ next: undefined }))
        : append(sequences);
    }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "OrchestrationEventStore.appendAgentEvents:insert",
          "OrchestrationEventStore.appendAgentEvents:decode",
        ),
      ),
    );

  const readAgentEvents: OrchestrationEventStore["Service"]["readAgentEvents"] = (input) => {
    const totalLimit =
      input?.limit === undefined ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.floor(input.limit));
    if (totalLimit === 0) {
      return Stream.empty;
    }
    return Stream.paginate(
      { cursor: input?.afterSequence ?? 0, remaining: totalLimit },
      ({ cursor, remaining }) => {
        const pageLimit = Math.min(remaining, READ_PAGE_SIZE);
        return readApplicationRows({
          afterSequence: cursor,
          ...(input?.throughSequence === undefined
            ? {}
            : { throughSequence: input.throughSequence }),
          ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
          ...(input?.commandId === undefined ? {} : { commandId: input.commandId }),
          ...(input?.eventType === undefined ? {} : { eventType: input.eventType }),
          onlyAgentEvents: true,
          limit: pageLimit,
        }).pipe(
          Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.readAgentEvents:query")),
          Effect.map((rows) => {
            const last = rows.at(-1);
            const nextRemaining = remaining - rows.length;
            return [
              rows,
              last === undefined ||
              rows.length < pageLimit ||
              nextRemaining <= 0 ||
              (input?.throughSequence !== undefined && last.sequence >= input.throughSequence)
                ? Option.none()
                : Option.some({ cursor: last.sequence, remaining: nextRemaining }),
            ] as const;
          }),
        );
      },
    ).pipe(
      Stream.mapEffect((row) =>
        rowToV2StoredEvent(row).pipe(
          Effect.mapError(
            toPersistenceDecodeError("OrchestrationEventStore.readAgentEvents:decode"),
          ),
        ),
      ),
    );
  };

  const latestAgentSequence: OrchestrationEventStore["Service"]["latestAgentSequence"] = (
    threadId,
  ) =>
    sql<{ readonly sequence: number | null }>`
      SELECT MAX(sequence) AS sequence
      FROM orchestration_events
      ${
        threadId === undefined
          ? sql``
          : sql`INDEXED BY idx_orchestration_events_agent_stream_sequence`
      }
      WHERE application_event_version = 2
        AND aggregate_kind = 'thread'
        ${threadId === undefined ? sql`` : sql`AND stream_id = ${threadId}`}
    `.pipe(
      Effect.map((rows) => rows[0]?.sequence ?? 0),
      Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.latestAgentSequence:query")),
    );

  // The OR planner otherwise scans every V2 event instead of seeking the final sequence.
  const latestApplicationSequence = sql<{ readonly sequence: number | null }>`
    SELECT MAX(sequence) AS sequence
    FROM orchestration_events INDEXED BY idx_orchestration_events_application_high_water
    WHERE aggregate_kind = 'project'
      OR (application_event_version = 2 AND aggregate_kind = 'thread')
  `.pipe(
    Effect.map((rows) => rows[0]?.sequence ?? 0),
    Effect.mapError(
      toPersistenceSqlError("OrchestrationEventStore.latestApplicationSequence:query"),
    ),
  );

  const readApplicationEventPage = (input: {
    readonly afterSequence: number;
    readonly throughSequence: number;
    readonly limit: number;
  }): Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError> =>
    Stream.fromEffect(
      readApplicationRows(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("OrchestrationEventStore.readApplicationEvents:query"),
        ),
      ),
    ).pipe(
      Stream.flatMap(Stream.fromIterable),
      Stream.mapEffect((row) =>
        rowToApplicationStoredEvent(row).pipe(
          Effect.mapError(
            toPersistenceDecodeError("OrchestrationEventStore.readApplicationEvents:decode"),
          ),
        ),
      ),
    );

  const catchUpApplicationEvents = (input: {
    readonly afterSequence: number;
    readonly throughSequence: number;
  }): Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError> => {
    return Stream.paginate(input.afterSequence, (afterSequence) =>
      readApplicationEventPage({
        afterSequence,
        throughSequence: input.throughSequence,
        limit: READ_PAGE_SIZE,
      }).pipe(
        Stream.runCollect,
        Effect.map((events) => {
          const last = events.at(-1);
          return [
            events,
            last === undefined ||
            events.length < READ_PAGE_SIZE ||
            last.sequence >= input.throughSequence
              ? Option.none()
              : Option.some(last.sequence),
          ] as const;
        }),
      ),
    );
  };

  const streamProjectedApplicationEvents: OrchestrationEventStore["Service"]["streamProjectedApplicationEvents"] =
    (input) =>
      replayAndBufferProjectedLiveEvents({
        subscribe: PubSub.subscribe(committedEvents),
        latestSequence: latestApplicationSequence,
        afterSequence: input.afterSequence ?? 0,
        project: input.project,
        replay: (throughSequence) =>
          catchUpApplicationEvents({
            afterSequence: input?.afterSequence ?? 0,
            throughSequence,
          }),
      }).pipe(
        Stream.catchTag("LiveStreamBufferError", (cause) =>
          Stream.fail(
            toPersistenceSqlError("OrchestrationEventStore.streamApplicationEvents:buffer")(cause),
          ),
        ),
      );

  const streamApplicationEvents: OrchestrationEventStore["Service"]["streamApplicationEvents"] = (
    input,
  ) => streamProjectedApplicationEvents({ ...input, project: (event) => event });

  const prunedThroughSequence = sql<{ readonly last_sequence: number }>`
    SELECT last_sequence FROM orchestration_v2_projection_metadata
    WHERE projection_name = ${EVENT_LOG_PRUNED_THROUGH}
  `.pipe(
    Effect.map((rows) => rows[0]?.last_sequence ?? 0),
    Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.prunedThroughSequence:query")),
  );

  return {
    appendProjectEvent,
    appendAgentEvents,
    readAgentEvents,
    latestAgentSequence,
    latestApplicationSequence,
    prunedThroughSequence,
    readApplicationEvents: catchUpApplicationEvents,
    publishCommitted: (events) => PubSub.publishAll(committedEvents, events).pipe(Effect.asVoid),
    streamApplicationEvents,
    streamProjectedApplicationEvents,
  } satisfies OrchestrationEventStore["Service"];
});

export const layer = Layer.effect(OrchestrationEventStore, makeEventStore);
