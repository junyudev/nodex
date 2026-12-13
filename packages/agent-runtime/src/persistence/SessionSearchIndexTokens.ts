import type * as SqlClient from "effect/sql/SqlClient";

export const searchTermTag = (field: "message" | "action") => `${field[0]}#`;
export const searchPairToken = (left: string, right: string) => `p#${left.length}#${left}${right}`;

/**
 * Each indexed item is its own FTS row. Its rowid holds the chat's key above a 32-bit item
 * sequence, so a posting names its chat without a lookup and one chat's rows form a range.
 */
export const searchChatOf = (sql: SqlClient.SqlClient, rowid: string) =>
  sql.literal(`(${rowid}>>32)`);
export const searchChatRows = (sql: SqlClient.SqlClient, key: string) =>
  sql.literal(`BETWEEN (${key}<<32) AND (${key}<<32)+4294967295`);
export const nextSearchRow = (sql: SqlClient.SqlClient, chat: string) =>
  sql.literal(`((${chat}.id<<32)|${chat}.next_item)`);
