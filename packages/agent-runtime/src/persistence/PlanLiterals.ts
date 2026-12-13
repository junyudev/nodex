/**
 * Values SQLite's query planner reads, written into the statement text.
 *
 * SQLite compiles a cached statement again before every run when it binds a value the planner
 * reads: a `LIMIT`, or a value compared with a column that a partial index restricts to a literal
 * (`type = ?` against an index `WHERE type = 'user_message'`). Each run then holds its connection,
 * and the writer, for a whole compile. Written as literals, each distinct value keeps one cached
 * statement. Only code-owned values belong here; anything else stays a bound parameter.
 *
 * @module PlanLiterals
 */
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

/** A row count for `LIMIT`. */
export const limit = (sql: SqlClient.SqlClient, rows: number): Statement.Fragment => {
  if (!Number.isSafeInteger(rows) || rows < 0) throw new RangeError(`Invalid row limit: ${rows}`);
  return sql.literal(String(rows));
};

const PLAIN_TEXT = /^[\w.:-]+$/u;

/** A member of a closed, code-owned set of text constants. */
export const text = (
  sql: SqlClient.SqlClient,
  allowed: ReadonlySet<string>,
  value: string,
): Statement.Fragment => {
  if (!allowed.has(value) || !PLAIN_TEXT.test(value))
    throw new RangeError(`Not a known SQL constant: ${value}`);
  return sql.literal(`'${value}'`);
};
