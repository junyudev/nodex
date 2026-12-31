/**
 * What an adapter keeps of its provider's conversations, by their native ids. A conversation that
 * is unloaded takes all of it along, so a table made here cannot be left behind.
 */
export class NativeThreadTables {
  readonly #tables: Array<{ delete(nativeThreadId: string): boolean }> = [];

  map<Value>(): Map<string, Value> {
    return this.#own(new Map<string, Value>());
  }

  set(): Set<string> {
    return this.#own(new Set<string>());
  }

  forget(nativeThreadId: string): void {
    for (const table of this.#tables) table.delete(nativeThreadId);
  }

  #own<Table extends { delete(nativeThreadId: string): boolean }>(table: Table): Table {
    this.#tables.push(table);
    return table;
  }
}
