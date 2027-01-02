import type { ModModules } from "../../../src/shared/mods/module-loader";
import type { ModPlace } from "../../../src/shared/mods/places";

/**
 * What the Host and the thread that runs background modules say to each other. Both ends ship
 * together, so the messages need no version. The Host treats everything a Mod returns as
 * untrusted.
 */

/** A function to call, or `describe` for the names of the functions a module has. */
export type EngineFunction = ModPlace | "describe";

/** What a Mod stored, as Nodex had it at one moment. */
export interface EngineStored {
  readonly values: Readonly<Record<string, unknown>>;
  /** Values with a smaller number are older. */
  readonly revision: number;
  /** The last of the instance's own writes that they include. */
  readonly written: number;
}

export type EngineRequest = { readonly seq: number; readonly instance: string } & (
  | { readonly type: "load"; readonly program: ModModules }
  | { readonly type: "unload" }
  | {
      readonly type: "run";
      readonly run: number;
      readonly fn: EngineFunction;
      readonly input: unknown;
      readonly stored: EngineStored;
      readonly language: string;
      readonly budgetMs: number;
      /** Whether it may ask Nodex for anything and store. Without it, only its result gets out. */
      readonly reaches: boolean;
      /** Whether somebody reads what it logs. */
      readonly logs: boolean;
    }
  /** Nobody waits for the run any more. */
  | { readonly type: "stop"; readonly run: number }
  | {
      readonly type: "answer";
      readonly call: number;
      readonly value?: unknown;
      readonly error?: string;
      /** Present when what the Mod stored changed meanwhile. */
      readonly stored?: EngineStored;
    }
);

export interface EngineProblem {
  readonly message: string;
  /** Package-relative file, with a line when it is known. */
  readonly path?: string;
  /** Set when the code was stopped rather than mistaken. */
  readonly limit?: "time" | "memory";
  /** The words come from the Mod's code, so they can hold whatever it was given. */
  readonly thrown?: true;
}

/** Something a module asks Nodex for while one of its functions runs. */
export type EngineCall =
  | { readonly kind: "nodex"; readonly tool: string; readonly args: unknown }
  | {
      readonly kind: "server";
      readonly server: string;
      readonly tool: string;
      readonly args: unknown;
    };

/** A value the Mod stored, or a key it removed when there is none. */
export interface EngineChange {
  readonly key: string;
  readonly value?: unknown;
}

export type EngineReply =
  /** The thread is done with this request and takes the next. */
  | { readonly type: "handled"; readonly seq: number }
  | ({ readonly instance: string; readonly run: number } & (
      | { readonly type: "returned"; readonly value: unknown }
      | { readonly type: "failed"; readonly problem: EngineProblem }
      | { readonly type: "call"; readonly call: number; readonly request: EngineCall }
      /** Writes the run made one after the other, and the number they share. */
      | {
          readonly type: "store";
          readonly write: number;
          readonly changes: readonly EngineChange[];
        }
      | { readonly type: "log"; readonly line: string }
    ));

/** The functions a module has, by the places they belong to. */
export interface EngineDescription {
  readonly commands: readonly string[];
  readonly places: readonly Exclude<ModPlace, "command">[];
}

/** Nodex → the code around the module, inside the engine. */
export type GuestRequest =
  | Pick<Extract<EngineRequest, { type: "run" }>, "type" | "run" | "fn" | "input" | "language">
  | Pick<Extract<EngineRequest, { type: "answer" }>, "type" | "call" | "value" | "error">;

/**
 * The code around the module → Nodex. The module shares its realm and can change what it sends, so
 * the engine reads this as untrusted.
 */
export type GuestReply = { readonly run: number } & (
  | { readonly type: "returned"; readonly value: unknown }
  | { readonly type: "failed"; readonly message: string; readonly stack?: string }
  | { readonly type: "call"; readonly call: number; readonly request: EngineCall }
  | ({ readonly type: "store" } & EngineChange)
  | { readonly type: "log"; readonly line: string }
);

/** What the engine hands the code around the module, and takes back from it. */
export interface GuestScope {
  __nodexMod: {
    /** Before it ran: the program, where to send replies, and what the Mod stored. */
    readonly program: string;
    readonly post: (reply: string) => void;
    /** The value's JSON. */
    readonly read: (key: string) => string | undefined;
    /** After it ran. */
    define?: (path: string, factory: unknown) => void;
    receive?: (request: string) => void;
  };
}
