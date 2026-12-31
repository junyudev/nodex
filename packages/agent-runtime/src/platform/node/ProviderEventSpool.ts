// @effect-diagnostics nodeBuiltinImport:off
import { DatabaseSync } from "node:sqlite";
import { ProviderAdapterV2Event } from "@nodex/provider-core/server/ProviderAdapter";
import * as Schema from "effect/Schema";

const codec = Schema.fromJsonString(Schema.toCodecJson(ProviderAdapterV2Event));
const encode = Schema.encodeSync(codec);
const decode = Schema.decodeUnknownSync(codec);

/**
 * A private temporary SQLite database has a bounded page cache, reuses pages as the
 * reader catches up and leaves no file to recover. It never takes the history writer's
 * lock. Losing it with the process is the same as losing the in-memory queue.
 */
export function openProviderEventSpool() {
  const database = new DatabaseSync("");
  try {
    database.exec("PRAGMA journal_mode = OFF; CREATE TABLE events (payload TEXT NOT NULL)");
    const append = database.prepare("INSERT INTO events VALUES (?)");
    const take = database.prepare(
      "DELETE FROM events WHERE rowid = (SELECT MIN(rowid) FROM events) RETURNING payload",
    );
    return {
      append(event: ProviderAdapterV2Event) {
        append.run(encode(event));
      },
      take() {
        const row = take.get();
        return row === undefined ? undefined : decode(row.payload);
      },
      close: () => database.close(),
    };
  } catch (cause) {
    database.close();
    throw cause;
  }
}
