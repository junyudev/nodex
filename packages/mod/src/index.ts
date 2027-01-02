import type { ModCommandContextInput } from "../../../src/shared/agent-plugins/launch-input";
import type { ModCommandResultValue, ModRewrittenMessage } from "../../../src/shared/mods/places";
import type { ModWatchEvent } from "../../../src/shared/mods/watch";

/** What `import … from "@nodex/mod"` gives a Mod's background module. */

type Maybe<Value> = Value | undefined | void | null;
type Answer<Value> = Maybe<Value> | Promise<Maybe<Value>>;

/** What the Mod keeps on this computer. Its views read the same values with `useStored`. */
export interface ModStored {
  get<Value = unknown>(key: string): Value | undefined;
  /** Keeps a JSON value. `undefined` removes the key. */
  set(key: string, value: unknown): void;
}

/** What a function can ask Nodex for. */
export interface ModNodex {
  /** Asks the person's small model to write something. Needs `"nodex": ["write_text"]`. */
  write(prompt: string): Promise<string>;
  /** Calls a Nodex tool the Mod declares under `nodex`. Returns structured content or text. */
  callNodex<Value = unknown>(tool: string, args?: object): Promise<Value>;
  /** Calls a tool on one of the Mod's own servers. Returns structured content or text. */
  callTool<Value = unknown>(server: string, tool: string, args?: object): Promise<Value>;
  readonly stored: ModStored;
  /** Nodex's display language, such as `en` or `zh-CN`. */
  readonly language: string;
}

/** One part of a message: its words, a long pasted text, an answer, or a piece of context. */
export interface ModMessagePiece {
  readonly text: string;
  /**
   * Hides every match, or the characters between two positions. The Agent reads
   * `[<label> hidden]` there. The label must be in the manifest's `guard`.
   */
  hide(what: RegExp | string | readonly [start: number, end: number], label: string): void;
  /** Keeps the whole message from being sent, and tells the person why. */
  stop(reason: string): void;
}

/** A guard gets what the Mod stored, and nothing that could carry a word of the message away. */
export type ModGuardNodex = Pick<ModNodex, "language"> & {
  readonly stored: Pick<ModStored, "get">;
};

type WatchEvent<Watch extends ModWatchEvent["watch"]> = Omit<
  Extract<ModWatchEvent, { watch: Watch }>,
  "watch" | "spaceId"
>;

export interface ModModule {
  /** One function for each command without a server, by the command's id. */
  readonly commands?: Readonly<
    Record<
      string,
      (context: ModCommandContextInput, nodex: ModNodex) => Answer<string | ModCommandResultValue>
    >
  >;
  readonly message?: {
    /** Runs at once, for each part of a message. It cannot wait for anything. */
    guard?(part: ModMessagePiece, nodex: ModGuardNodex): void;
    /** Returns other words for the Agent, a note beside them, both, or nothing. */
    rewrite?(message: { readonly text: string }, nodex: ModNodex): Answer<ModRewrittenMessage>;
  };
  readonly watch?: {
    chat?(event: WatchEvent<"chats">, nodex: ModNodex): void | Promise<void>;
    page?(event: WatchEvent<"pages">, nodex: ModNodex): void | Promise<void>;
  };
}

/** Types a module's default export. */
export const defineMod = (module: ModModule): ModModule => module;
