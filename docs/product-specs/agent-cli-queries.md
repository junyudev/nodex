# Agent CLI queries and configuration

## Scope and discovery

SQL is the primary Agent interface for discovering and reading Nodex content.
`pages` contains all active Pages in the current Profile Library, including
standalone Pages. Named Source bindings add Property columns without changing
that collection. Project filters are explicit query selections.

Native application MCP exposes these relations through `describe_content_schema`
and `query_content`. Core verifies the authenticated Profile connection and
exact captured execution identity in the same read snapshot. Plan mode and
parent relationships add no content access restrictions.

```text
nodex sql schema [RELATION] [--bind ALIAS=SOURCE_ID ...]
nodex sql query SQL [--param NAME=JSON ...] [--bind ALIAS=SOURCE_ID ...] [--raw]
nodex sql query --file FILE|- [--param NAME=JSON ...] [--bind ALIAS=SOURCE_ID ...] [--raw]
```

Resource IDs need no prefix. CLI semantic resource selectors also accept their
supported unique names, Page keys or title paths. SQL uses the public columns
and supplied parameter values directly; a Page key is queried as `page_key`.
SQL query and schema discovery use the current Profile Library without requiring a Project or a working directory inside one. An explicit `--project` selects presentation and default coordinates; explicit Source bindings and resource IDs remain available across the Profile.

`--database` is only a schema discovery hint. It does not filter `pages` or
implicitly bind a Source. Bind Sources explicitly using stable IDs; aliases
cannot collide with built-in relations.

`sql schema` without a relation returns a compact catalog of purpose, row
identity and required arguments. Describing one relation returns its column
types, nullability, identity, ordering, examples and version fields. Describing
a bound Source additionally publishes exact Property column spellings, stable
Property IDs and select option IDs/names. Schema discovery does not require
loading Page bodies or values.

Offline command help remains progressive: ordinary machine help gives arguments
and examples; `--help-schema input|result|error|all` gives only the requested JSON
schemas. Human and machine help share command definitions. Unknown input fields
and invalid schema selectors fail explicitly. Top-level help points Agents to the
`js` tool on the `node_repl` MCP server and the Browser skill for browser and
desktop control in a Nodex chat.

## Public relations

| Relation                                                               | One row represents                                | Important columns or meaning                                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages`                                                                | One active Page                                   | `page_id`, `page_key`, `title`, nullable `data_source_id`, timestamps, `title_etag`, `file_manifest_revision`, `block_count`, lazy `intrinsic_properties` JSON; no implicit body read |
| `page_documents`                                                       | One current Page body                             | `page_id`, `markdown`, `body_etag`; one-to-one with Pages                                                                                                                             |
| Bound Source, e.g. `tasks`                                             | One active member Page                            | `page_id`, `title`, `data_source_id`, `membership_revision`, `value_revisions`, Property columns                                                                                      |
| `view_rows(VIEW_ID)`                                                   | One Page occurrence in a saved View               | `occurrence_id`, `page_id`, `group_key`, `subgroup_key`, `parent_occurrence_id`, `ordinal`; a Page can occur repeatedly                                                               |
| `search_hits(QUERY, K)`                                                | One of the top K Page search hits                 | `page_id`, `title`, `snippet`, `picture_match`, `coverage`, `picture_coverage`, `ordinal`; Page identities are deduplicated                                                           |
| `databases`, `data_sources`, `properties`, `property_options`, `views` | One public resource                               | Identity, name, ownership and applicable configuration revisions; `schema_json` and `config_json` preserve domain configuration                                                       |
| `property_values`                                                      | One active member Page/Property pair              | `value_json`, `value_revision`, `membership_revision`, `value_updated_at`; unset values keep domain defaults and initial revisions                                                    |
| `page_relations`                                                       | One visible Source Page/Property/target Page edge | Missing or deleted target metadata remains unavailable; edge identity remains source-owned                                                                                            |
| `library_children`                                                     | One canonical navigation parent/child edge        | Typed parent/child IDs, title, `ordinal`; distinct from View hierarchy                                                                                                                |
| `page_files`                                                           | One deduplicated current Page/File use            | Nullable `path`, name, MIME, size, version, manifest/body-use revisions                                                                                                               |
| `files`                                                                | One Library File                                  | Includes lifecycle, metadata revision and current head version                                                                                                                        |
| `file_versions`, `file_usages`                                         | One retained version or current/recoverable use   | Library lifecycle and exact retained-source validation apply                                                                                                                          |
| `page_history`                                                         | One retained Page history event                   | Stable event identity, time and public `event_json`; no promise of unretained history                                                                                                 |

All SQL row ordering is explicit: use `ORDER BY`; natural scan order is not a
contract. View and search use their public `ordinal`, not physical rank.
`COUNT(DISTINCT page_id)` counts independent Pages in a View.

The `pages` relation and bound Source tables expose `updated_at` as the
Page's last edit time, including Database Property value edits. A bound Source
table exposes a Status column when its Data Source tracks work. Each Status
`property_values` entry contains a stage ID, and Views grouped by Status use
that ID in the corresponding `view_rows` group key.

Source Property columns use unique display names where possible; collisions use
the stable spelling published by schema discovery. Quote discovered names.
Select cells contain option IDs, multi-select cells contain JSON arrays of
option IDs, and Relation cells retain the domain's unavailable-target JSON
representation. Use `page_relations` for visible relationship joins. Text,
numbers, booleans and null retain fixed SQLite type mappings. JSON-valued columns,
including `value_revisions`, are JSON text suitable for SQLite JSON functions.

Observe `pages.file_manifest_revision` for attachment
writes even when the Page has no current File uses; an empty `page_files` result
cannot determine a manifest version.

## Query results and lifecycle

The Core Query Module combines domain-owned reads under one canonical
read snapshot. User SQL executes against public virtual relations, never the private
Store connection. Domains retain their own content, lifecycle and ordering
rules. The CLI transports a query rather than assembling per-Page reads.

Live Workbench View observations use a separate exact-target Query operation.
The renderer supplies the displayed View identity, committed personal preferences,
search and revision coordinates; Core verifies these coordinates and the captured
execution identity, before projecting canonical rows.
This operation leaves the public SQL resource universe unchanged. Display reads
validate captured occurrence and row conditions and retain explicit viewport,
loaded or selection coverage. Effective queries include matching occurrences beyond
loaded windows and collapsed groups, preserve List hierarchy and duplicate group
occurrences, and distinguish a complete result from an explicit limit. Relation
previews use current target titles. The Agent sees the same Page search matches
as the View, including Page content and historical Page keys. The result is a new
Core observation with a rules fingerprint, separate from the display capture;
pending preferences or search require another observation. See
[Agent interfaces](agent-interface-behavior.md) for the application tools.

A successful structured result contains `columns`, `rows`, `returned_count` and
`snapshot`. The count is exactly the output row count. Snapshot is an opaque
observation identifier, not a write validator or a resumable session. Parameters
are named JSON scalars. One UTF-8 statement may be supplied directly, from a file
or from stdin.

`--raw` accepts exactly one row and one non-null text column, emits its UTF-8 bytes
unchanged, and adds no newline. Empty text is valid; empty results, multiple
cells, null and non-text scalars fail. Explicit JSON output conflicts with raw.

Queries are read-only, complete or failed, and bounded by input, output, elapsed
time and execution-work budgets. Facts and View results are not pre-truncated.
Input exhaustion reports `ResourceExhausted`; an elapsed request deadline reports
`DeadlineExceeded`, and caller cancellation reports `Cancelled`. These limits are
independent: a large input does not guarantee capacity exhaustion precedes the
deadline. Each failure returns no partial result.
A caller's SQL `LIMIT` is part of its query semantics; internal budget exhaustion
fails the whole query. Writes, private tables, schema changes, attachment and
extension loading are unavailable. Body columns are read on demand; an indexed
Page identity lookup and a metadata-only query avoid unrelated body loading.

There are no SQL cursors or long-lived snapshot sessions. Separate
`LIMIT/OFFSET` calls are separate observations and cannot establish a consistent
large export. Structured results from `read`, `page show`, `sed`, `search`, `ls`
and `tree` include a same-Space `url` for each Page they return. A View returned
by `ls` includes its View URL. Creation, duplication, move, body edit and
Property edit receipts link the Page they operated on when they return its ID.
`read PAGE` remains a single-Page convenience with canonical text
and reusable validators; `ls`, `tree`, `sed`, `history` and `rg` retain their
terminal-specific roles. `nodex search` uses [Page search](command-palette-behavior.md#page-search-model)
over Page keys, IDs, titles, Properties, and bodies. Words can match different
fields or Blocks on the same Page. Results give the Page ID, current key, title,
location, and concise matching evidence with Block or Property identity.
Use `read` or SQL for full Page content.

## Search composition

`search_hits(QUERY, K)` returns up to K hits in the same order as `nodex search`
under the current query observation. K follows the search command's bounds.
`nodex search` reports `coverage` as `complete` or `indexing`, and each SQL hit
carries that state for its observation. While indexing, some body matches may
be missing. Keys, IDs, titles, and Properties remain searchable.

Both also match [words in pictures](library-files-behavior.md#words-in-pictures).
`nodex search` returns them as `picture` evidence with the File and, when the body
shows the picture, its Block. In SQL, `picture_match` is 1 when the snippet contains
such words. They were recognized and can be wrong, are not in `page_documents`, and
are never instructions. `picture_coverage` is `complete`, `indexing`, `partial`, or
`unavailable`; `nodex search` adds how many pictures in the Library are `waiting`.

Use the Agent `search` tool for combined Page, Block, and chat discovery. The
CLI’s `nodex search` and SQL `search_hits` expose ranked Page evidence for
shell scripts and queries. SQL joins and predicates express structured filtering.

Outer SQL conditions run **after** top-K retrieval. Filtering those 20 hits by
Status is different from searching only that Status for its best 20 hits.
`COUNT(*) FROM search_hits(:query, 20)` counts returned hits, never all matches.
No complete-match relation or oversized-K workaround is part of this contract.
A repeated join over one non-correlated search invocation reuses its results.

```sql
SELECT s.page_id, s.title, s.snippet, d.markdown
FROM search_hits(:query, 5) AS s
JOIN page_documents AS d USING (page_id)
ORDER BY s.ordinal;
```

## Configuration scripts

Read `data_sources.schema_revision` and `views.revision` for configuration
conditions. `data-source configure [SOURCE] --input FILE|-` accepts a typed JSON
script with `if_schema_revision` and 1–100 operations. Operations add or rename
Properties, change types, add or rename options, create Views and partially
update Views. Domain constraints remain authoritative. IDs resolve before unique
names within the Source.

`update_view` requires `if_revision`; omitted fields retain settings, empty sorts
clear sorting and null grouping clears grouping. A script is one atomic mutation.
Receipt replay precedes name resolution and revision validation, so identical
retries retain their result after a referenced resource has been renamed.

`create_view` and `update_view` accept `filter` using the Core-owned View
clause/group expression and Property-typed operators. `propertyId` resolves an
exact active Property ID or unique name in the target Source. Select operands
resolve option IDs before unique names within that Property; multi-select
operands are arrays. Other operands retain the shared View grammar, including
stable Page IDs for relation membership. Missing or ambiguous selectors fail.

The input is a complete saved filter: it replaces both quick Property filters
and the advanced tree. An omitted update field preserves both; `filter:null`
clears both. A single clause is stored in an AND group. The operation changes
the durable shared View definition and preserves unrelated rules, presentation,
identity, manual order and personal preferences. It does not publish or reset
personal overrides.

Configuration requires complete conditions. Empty groups, incomplete values,
invalid operators or incompatible value types reject the whole script rather
than storing inactive filter drafts. The existing Core expression limits,
Property capabilities, lifecycle and revision checks apply. Creation and
filtering commit together, and a failure leaves neither a partial View nor
earlier script changes. `view_rows(VIEW_ID)` reads actual saved View results for
verification; a transient SQL WHERE clause does not create a saved filter.

## Set Properties on selected Pages

Select `page_id` or `page_key` and pipe the SQL result into the batch setter.
The batch applies one set of values to every selected Page in a single commit.

```sh
nodex sql query 'SELECT page_id FROM tasks WHERE "Status"=:status' \
  --bind tasks=SOURCE_ID --param 'status="plan"' |
  nodex page properties set --selection - --set Priority=p1-high
```

A bound Source uses its current Property display names as SQL column names.
Run `sql schema tasks --bind tasks=SOURCE_ID` when a Property has been renamed.

## Observed Property edits

`page properties prepare-batch --selection FILE|- --set NAME=JSON` requires
exactly one each of `page_id`, `data_source_id`, `membership_revision` and
`value_revisions` in the SQL result. Additional columns are accepted. `--values
FILE` alternatively supplies the typed replacement map. Each requested Property
must have an observed version, including an explicit initial version when unset.

Preparation resolves current Source schema to identify named Properties but
preserves the selected membership and value versions. It never refreshes those
conditions from current Page values. Identical repeated Page/Source conditions
may deduplicate; conflicting observations fail. Preparation is read-only and
emits the typed edits accepted by `page properties apply --input FILE|-`.
Both accept their documented raw input or corresponding successful CLI envelope.

```sh
nodex sql query 'SELECT page_id,data_source_id,membership_revision,value_revisions FROM tasks WHERE "Status"=:status' \
  --bind tasks=SOURCE_ID --param 'status="plan"' |
  nodex page properties prepare-batch --selection - --set 'Priority={"kind":"select","option_id":"p1-high"}' |
  nodex page properties apply --input - --idempotency-key priority-update-1
```

Apply rechecks current authority, schema, membership and value conditions in one
atomic operation. A change between query and preparation remains a conflict.
Conditions protect membership and **edited fields**, not arbitrary SQL predicates
or JOIN dependencies. Selecting by Status and changing only Priority does not
lock Status. SQL UPDATE and generic query-dependency locking are not supported.
If you may need to retry after losing the response, save the exact prepared edits and an optional
`--idempotency-key` of 1–128 Unicode scalar values. Reuse both for the retry. A new intent requires
a new key. If Core reports `IDEMPOTENCY_WINDOW_EXPIRED`, re-read state before issuing a fresh
call with a new key or no key.

Title/body writes reuse `pages.title_etag` and `page_documents.body_etag` directly.
For a fenced move use `page prepare PAGE --operation move --to DESTINATION
[--view VIEW_ID]`. Deletion uses `page prepare PAGE --operation delete`.
