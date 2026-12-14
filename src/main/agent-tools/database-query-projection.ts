import type { components } from "@nodex/core-protocol";
import type { JsonValue } from "../../shared/nodex-agent-tools/base-schemas";

type CoreAgentQuery = components["schemas"]["DatabaseAgentQuery"];
type CoreAgentProperty = components["schemas"]["DatabaseAgentProperty"];
type CoreRowSummary = components["schemas"]["DatabaseRowSummary"];

interface AgentQuerySelect {
  readonly documentSummary?: boolean;
}

/**
 * Agent rows read like the Board they come from: every projected Property on every row,
 * Select-like values by option id with names in the descriptor, Relations as Page references
 * with their total, and Owner and Assignee as the assignments Agents write back.
 */
export const projectAgentDatabaseQuery = (
  query: CoreAgentQuery,
  select: AgentQuerySelect | undefined,
) => {
  const view = query.view ?? null;
  return {
    database: { databaseId: query.database.database_id, name: query.database.name },
    dataSource: {
      dataSourceId: query.data_source.data_source_id,
      name: query.data_source.name,
      properties: query.properties.map(agentProperty),
    },
    ...(view
      ? {
          view: {
            viewId: view.view_id,
            dataSourceId: view.data_source_id,
            name: view.name,
            layout: view.layout,
          },
        }
      : {}),
    rows: query.rows.items.map((row) => ({
      pageId: row.page_id,
      pageKey: row.page_key ?? null,
      title: row.title,
      values: Object.fromEntries(
        query.properties.map((property) => [property.property_id, agentValue(property, row)]),
      ),
      ...(view && row.rank_key
        ? { placement: { viewId: view.view_id, groupKey: row.effective_group_key ?? null } }
        : {}),
      ...(select?.documentSummary ? { documentSummary: row.description_preview } : {}),
    })),
  };
};

const agentProperty = (property: CoreAgentProperty) => ({
  propertyId: property.property_id,
  name: property.name,
  valueType: property.schema.kind,
  ...(property.schema.kind === "select" || property.schema.kind === "multi_select"
    ? { options: property.options.map(({ id, name }) => ({ id, name })) }
    : {}),
  ...(property.schema.kind === "relation"
    ? { targetDataSourceId: property.schema.target_data_source_id }
    : {}),
});

const agentValue = (property: CoreAgentProperty, row: CoreRowSummary): JsonValue => {
  const stored = row.database_values[property.property_id] as JsonValue | undefined;
  switch (property.schema.kind) {
    case "multi_select":
      return Array.isArray(stored) ? stored : [];
    case "relation":
      return agentRelation(stored);
    default:
      return stored ?? null;
  }
};

/** A hydrated Relation value is `{ kind: "relation", value: preview }`; empty values are absent. */
const agentRelation = (stored: JsonValue | undefined): JsonValue => {
  const preview =
    isRecord(stored) && stored.kind === "relation" && isRecord(stored.value) ? stored.value : null;
  if (!preview || !Array.isArray(preview.targets) || typeof preview.total_count !== "number") {
    return { pages: [], total: 0 };
  }
  return {
    pages: preview.targets.flatMap((target) =>
      isRecord(target) && target.kind === "visible"
        ? [
            {
              pageId: String(target.page_id),
              title: String(target.title),
              ...(target.lifecycle === "active" ? {} : { lifecycle: String(target.lifecycle) }),
            },
          ]
        : [],
    ),
    total: preview.total_count,
  };
};

const isRecord = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
