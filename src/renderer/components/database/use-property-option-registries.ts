import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  contentRoutingContextKey,
  type ContentRoutingContext,
} from "../../../shared/content-routing-context";
import type { DatabasePropertyOption } from "../../../shared/database-kernel";
import type { DataSourcePropertyRecordV2 } from "../../../shared/database-module-v2";
import { MAX_DATA_SOURCE_PROPERTY_OPTIONS } from "../../../shared/data-source-option-registry";
import { matchBuiltInDataSourceProperty } from "../../../shared/data-source-built-ins";
import { parseDataSourcePropertyId } from "../../../shared/database-identities";
import { projectPropertyOptions } from "@/lib/database-definition-projection";
import { useDefinitionWrites } from "@/lib/use-definition-writes";
import { readDatabasePropertyOptions } from "@/lib/database-view-authoring";
import {
  mergePropertyOptionPages,
  propertyOptionWindowMatchesProjection,
  readPropertyOptionWindow,
  type PropertyOptionWindow,
} from "@/lib/database-property-options-runtime";
import type { DataSourcePropertyOptionRegistryState } from "./data-source-property-editor-binding";

interface PropertyOptionRegistryEntry {
  /** The Property whose options these are. Another Property never inherits them. */
  readonly identity: string;
  /** The Property revision the options were asked for. */
  readonly revision: number;
  readonly options: readonly DatabasePropertyOption[];
  /** The Property revision the options are known to contain, or null before a read. */
  readonly loadedRevision: number | null;
  readonly state: DataSourcePropertyOptionRegistryState;
  readonly nextCursor: string | null;
  readonly projectionRevision: number | null;
  readonly seenCursors: readonly string[];
  readonly loadingMore: boolean;
}

type Entries = Readonly<Record<string, PropertyOptionRegistryEntry>>;

const EMPTY_REQUIRED_OPTION_IDS: Readonly<Record<string, readonly string[]>> = {};

const isOptionProperty = (property: DataSourcePropertyRecordV2): boolean =>
  property.lifecycle === "active" &&
  (property.valueType === "select" || property.valueType === "multi_select");

const isCompactSemanticRegistry = (property: DataSourcePropertyRecordV2): boolean => {
  const role = matchBuiltInDataSourceProperty(property);
  return role === "status" || role === "priority" || role === "estimate";
};

const initialEntry = (
  routingContext: ContentRoutingContext,
  property: DataSourcePropertyRecordV2,
): PropertyOptionRegistryEntry => {
  const options = readDatabasePropertyOptions(property);
  const complete = options.length >= property.optionCount;
  return {
    identity: JSON.stringify([
      contentRoutingContextKey(routingContext),
      property.dataSourceId,
      property.propertyId,
      property.valueType,
    ]),
    revision: property.revision,
    options,
    loadedRevision: complete ? property.revision : null,
    state: complete ? "ready" : "idle",
    nextCursor: null,
    projectionRevision: null,
    seenCursors: [],
    loadingMore: false,
  };
};

/**
 * Entries for the Properties a surface shows now. Options read for an earlier
 * revision of the same Property stay on screen until they are read again, so
 * changing one Property never empties a picker or the labels on cards.
 */
const entriesFor = (
  routingContext: ContentRoutingContext,
  properties: readonly DataSourcePropertyRecordV2[],
  current: Entries,
): Entries =>
  Object.fromEntries(
    properties.filter(isOptionProperty).map((property) => {
      const initial = initialEntry(routingContext, property);
      const entry = current[property.propertyId];
      const kept =
        entry?.identity === initial.identity &&
        (entry.revision === initial.revision ||
          (initial.state === "idle" && entry.loadedRevision !== null));
      return [
        property.propertyId,
        kept
          ? entry.revision === initial.revision
            ? entry
            : { ...entry, revision: initial.revision, state: "ready" as const, loadingMore: false }
          : initial,
      ];
    }),
  );

/**
 * Options that came with a View's rows are complete, but do not say how many
 * Pages use each one, so a surface that asks for them still gets a read. The
 * fixed Status options need no counts.
 */
const lacksUsage = (property: DataSourcePropertyRecordV2, entry: PropertyOptionRegistryEntry) =>
  entry.options.length > 0 && entry.projectionRevision === null && property.propertyId !== "status";

const isOutdated = (entry: PropertyOptionRegistryEntry): boolean =>
  entry.loadedRevision !== null && entry.loadedRevision !== entry.revision;

/** Reads the options a surface needs next, or everything it already shows once more. */
const readPropertyOptions = async ({
  routingContext,
  property,
  mode,
  current,
  latest,
}: {
  readonly routingContext: ContentRoutingContext;
  readonly property: DataSourcePropertyRecordV2;
  readonly mode: "first" | "more" | "again";
  readonly current: PropertyOptionRegistryEntry;
  /** The entry on screen by the time a further page arrives. */
  readonly latest: () => PropertyOptionRegistryEntry;
}): Promise<Partial<PropertyOptionRegistryEntry>> => {
  const readPage = (after: string | null) =>
    readPropertyOptionWindow(routingContext, property, after);
  const readMore = async () => {
    const page = await readPage(current.nextCursor).catch(() => null);
    const base = latest();
    return page &&
      propertyOptionWindowMatchesProjection(base.projectionRevision, page.projectionRevision)
      ? { base, page }
      : null;
  };
  const more = mode === "more" ? await readMore() : null;
  let page: PropertyOptionWindow = more?.page ?? (await readPage(null));
  let options = more ? mergePropertyOptionPages(more.base.options, page.options) : page.options;
  let seenCursors = more?.base.seenCursors ?? [];
  const follow = (cursor: string | null) => {
    if (cursor === null) return;
    if (seenCursors.includes(cursor))
      throw new Error("Property option registry returned a repeated cursor");
    seenCursors = [...seenCursors, cursor];
  };
  follow(page.nextCursor);
  // Reading again covers as much of the registry as was on screen.
  const shownBefore = mode === "again" ? current.options.length : 0;
  while (page.nextCursor && options.length < shownBefore) {
    const next = await readPage(page.nextCursor);
    if (next.projectionRevision !== page.projectionRevision) break;
    options = mergePropertyOptionPages(options, next.options);
    follow(next.nextCursor);
    page = next;
  }
  // optionCount belongs to the descriptor snapshot; this window may be newer.
  if (
    property.optionCount > MAX_DATA_SOURCE_PROPERTY_OPTIONS ||
    options.length > MAX_DATA_SOURCE_PROPERTY_OPTIONS
  ) {
    throw new Error("Property option registry exceeded its declared bound");
  }
  return {
    options,
    state: "ready",
    nextCursor: page.nextCursor,
    projectionRevision: page.projectionRevision,
    seenCursors,
    loadingMore: false,
  };
};

/** Shared, picker-driven option-window authority for Page Stage and Database View. */
export function usePropertyOptionRegistries({
  routingContext,
  properties,
  requiredOptionIds = EMPTY_REQUIRED_OPTION_IDS,
}: {
  readonly routingContext: ContentRoutingContext;
  readonly properties: readonly DataSourcePropertyRecordV2[];
  /** Selected identities whose labels are visible before a picker opens. */
  readonly requiredOptionIds?: Readonly<Record<string, readonly string[]>>;
}) {
  const [entries, setEntries] = useState<Entries>(() => entriesFor(routingContext, properties, {}));
  const entriesRef = useRef(entries);
  useLayoutEffect(() => {
    entriesRef.current = entries;
  }, [entries]);
  const loadsRef = useRef(new Set<string>());
  const propertyAuthorityKey = JSON.stringify([
    contentRoutingContextKey(routingContext),
    properties.map((property) => [
      property.dataSourceId,
      property.propertyId,
      property.revision,
      property.lifecycle,
      property.valueType,
      property.optionCount,
    ]),
  ]);
  const [authorityKey, setAuthorityKey] = useState(propertyAuthorityKey);
  if (authorityKey !== propertyAuthorityKey) {
    setAuthorityKey(propertyAuthorityKey);
    setEntries(entriesFor(routingContext, properties, entries));
  }

  const load = useCallback(
    (property: DataSourcePropertyRecordV2, mode: "first" | "more" | "again") => {
      if (!isOptionProperty(property)) return;
      const { propertyId } = property;
      const initial = initialEntry(routingContext, property);
      const current = entriesRef.current[propertyId] ?? initial;
      const { identity, revision } = current;
      const loadKey = `${identity}\0${revision}`;
      if (loadsRef.current.has(loadKey)) return;
      if (mode === "more" && (!current.nextCursor || current.state !== "ready")) return;
      const known = current.state === "ready";
      if (mode === "first" && known && !lacksUsage(property, current)) return;
      const update = (change: Partial<PropertyOptionRegistryEntry>) =>
        setEntries((all) => {
          const entry = all[propertyId] ?? initial;
          // The Property changed meanwhile, and its own read is on the way.
          if (entry.identity !== identity || entry.revision !== revision) return all;
          return { ...all, [propertyId]: { ...entry, ...change } };
        });
      if (mode === "first" && !known) update({ state: "loading", loadingMore: false });
      if (mode === "more") update({ loadingMore: true });

      loadsRef.current.add(loadKey);
      void readPropertyOptions({
        routingContext,
        property,
        mode,
        current,
        latest: () => entriesRef.current[propertyId] ?? current,
      })
        .then((change) => update({ ...change, loadedRevision: revision }))
        .catch((cause: unknown) => {
          console.error("Failed to load property options", cause);
          update(
            mode === "first" && known
              ? {}
              : { loadedRevision: revision, state: "error", loadingMore: false },
          );
        })
        .finally(() => loadsRef.current.delete(loadKey));
    },
    [routingContext],
  );

  const requestOptions = useCallback(
    (property: DataSourcePropertyRecordV2) => load(property, "first"),
    [load],
  );
  const requestMoreOptions = useCallback(
    (property: DataSourcePropertyRecordV2) => load(property, "more"),
    [load],
  );
  const requiredOptionEntries = useMemo(
    () =>
      Object.entries(requiredOptionIds).map(
        ([propertyId, optionIds]) => [propertyId, [...new Set(optionIds)]] as const,
      ),
    [requiredOptionIds],
  );

  useEffect(() => {
    for (const property of properties) {
      const entry = entries[property.propertyId];
      if (entry && isOutdated(entry)) load(property, "again");
      else if (entry?.state === "idle" && isCompactSemanticRegistry(property))
        load(property, "first");
    }
  }, [entries, load, properties]);

  useEffect(() => {
    const propertyById = new Map<string, DataSourcePropertyRecordV2>(
      properties.map((property) => [String(property.propertyId), property]),
    );
    for (const [propertyId, requiredIds] of requiredOptionEntries) {
      if (requiredIds.length === 0) continue;
      const property = propertyById.get(propertyId);
      const entry = entries[propertyId];
      if (!property || !entry || isOutdated(entry)) continue;
      const presentIds = new Set(entry.options.map((option) => option.id));
      if (requiredIds.every((optionId) => presentIds.has(optionId))) continue;
      if (entry.state === "idle") load(property, "first");
      else if (entry.state === "ready" && entry.nextCursor !== null) load(property, "more");
    }
  }, [entries, load, properties, requiredOptionEntries]);

  const writes = useDefinitionWrites();
  const options = useMemo(() => {
    const dataSourceIds = new Map(
      properties.map((property) => [String(property.propertyId), property.dataSourceId]),
    );
    return Object.fromEntries(
      Object.entries(entries).map(([id, entry]) => {
        const dataSourceId = dataSourceIds.get(id);
        const propertyId = parseDataSourcePropertyId(id);
        if (!dataSourceId) return [id, entry.options];
        // Core raises the Property's revision with every option it changes.
        const pending = writes.filter(({ receipt }) => {
          const committed = receipt?.committedRevisions[`property:${dataSourceId}:${id}`];
          return (
            receipt === null ||
            (committed !== undefined && committed > (entry.loadedRevision ?? entry.revision))
          );
        });
        return [
          id,
          projectPropertyOptions(
            entry.options,
            { dataSourceId, propertyId },
            pending.flatMap((write) => write.operations),
          ),
        ];
      }),
    ) as Readonly<Record<string, readonly DatabasePropertyOption[]>>;
  }, [entries, properties, writes]);

  return useMemo(
    () => ({
      options,
      states: Object.fromEntries(
        Object.entries(entries).map(([propertyId, entry]) => [propertyId, entry.state]),
      ) as Readonly<Record<string, DataSourcePropertyOptionRegistryState>>,
      hasMore: Object.fromEntries(
        Object.entries(entries).map(([propertyId, entry]) => [
          propertyId,
          entry.nextCursor !== null,
        ]),
      ) as Readonly<Record<string, boolean>>,
      loadingMore: Object.fromEntries(
        Object.entries(entries).map(([propertyId, entry]) => [propertyId, entry.loadingMore]),
      ) as Readonly<Record<string, boolean>>,
      requestOptions,
      requestMoreOptions,
    }),
    [entries, options, requestMoreOptions, requestOptions],
  );
}
