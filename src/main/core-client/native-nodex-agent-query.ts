import type {
  NodexAgentV3ReadCommandResult,
  NodexAgentV3ReadRequest,
} from "../../shared/nodex-agent-tools";
import { QueryDatabaseV6OutputSchema } from "../../shared/nodex-agent-tools/v6-schemas";
import { projectAgentDatabaseQuery } from "../agent-tools/database-query-projection";
import { nativeAgentClient, type NativeNodexAgentCore } from "./native-nodex-agent-core";
import { toCoreAgentExecutionAuthorization } from "./core-agent-execution-authorization";
import { mapNativeNodexAgentCoreError } from "./native-nodex-agent-page-update";

type QueryRequest = Extract<
  NodexAgentV3ReadRequest,
  {
    readonly tool: "query_database_view" | "query_data_source";
  }
>;

export async function readNativeDatabaseQuery(
  request: QueryRequest,
  runtime: NativeNodexAgentCore,
  signal?: AbortSignal,
): Promise<NodexAgentV3ReadCommandResult> {
  if (!request.authority) {
    return {
      ok: false,
      error: {
        code: "authorization_denied",
        message: "Native Agent Database query requires exact Turn authority",
        retryable: false,
        recovery: "start_new_task",
      },
    };
  }
  try {
    const authority = request.authority;
    const authorization = toCoreAgentExecutionAuthorization(
      runtime.identity.profileId,
      authority,
      request.callId ?? `nodex-agent:${request.tool}`,
    );
    const commonQuery = {
      authorization,
      cursor: request.input.page?.cursor ?? null,
      limit: request.input.page?.limit ?? null,
      projection_property_ids: request.input.select?.propertyIds ?? null,
    };
    const read =
      request.tool === "query_database_view"
        ? {
            kind: "agent_view_query" as const,
            view_id: request.input.viewId,
            query: commonQuery,
          }
        : {
            kind: "agent_data_source_query" as const,
            data_source_id: request.input.dataSourceId,
            query: {
              ...commonQuery,
              filter: request.input.filter ?? {
                kind: "group",
                operator: "and",
                children: [],
              },
              sort: request.input.sort ?? [],
            },
          };
    const client = nativeAgentClient(runtime, request.projectId);
    const snapshot = signal
      ? await client.databaseRead(read, { signal })
      : await client.databaseRead(read);
    if (
      snapshot.value.kind !== "agent_view_query" &&
      snapshot.value.kind !== "agent_data_source_query"
    ) {
      throw new Error("Core returned the wrong Agent Database query variant");
    }
    return {
      ok: true,
      tool: request.tool,
      output: QueryDatabaseV6OutputSchema.parse({
        data: projectAgentDatabaseQuery(snapshot.value.value, request.input.select),
        page: {
          hasMore: snapshot.value.value.rows.next_cursor != null,
          ...(snapshot.value.value.rows.next_cursor
            ? { nextCursor: snapshot.value.value.rows.next_cursor }
            : {}),
        },
      }),
    };
  } catch (error) {
    return { ok: false, error: mapNativeNodexAgentCoreError(error) };
  }
}
