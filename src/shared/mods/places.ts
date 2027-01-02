import { z } from "zod";

/**
 * Where a Mod's background module takes part in Nodex. This table is the only definition: it
 * types the author's functions, limits and checks what each one returns, and becomes the
 * reference in the authoring guide.
 *
 * A place works in one of four ways:
 * - `run`: the person runs it.
 * - `guard`: it can only hide a part or stop the whole. Nothing it is given can leave it.
 * - `rewrite`: it proposes a change beforehand. The original is kept and the change can be seen.
 * - `watch`: it is told afterwards and changes nothing.
 */
interface ModPlaceSpec {
  readonly way: "run" | "guard" | "rewrite" | "watch";
  /** The function in the module. */
  readonly handler: string;
  /** What `mod.json` has to say for Nodex to call it. */
  readonly declares: string;
  readonly doc: string;
  /** How much of its own running time one call may use. Waiting for Nodex does not count. */
  readonly budgetMs: number;
  /** How long one call may take with everything it waits for. */
  readonly deadlineMs: number;
  readonly returns: z.ZodType;
}

/** How many requests of one function Nodex answers at a time. Further ones wait for their turn. */
export const MOD_REQUESTS_AT_ONCE = 4;

/** The longest message, and the longest note beside one, that a Mod may write. */
const MAX_MESSAGE = 400_000;
const MAX_NOTE = 20_000;

/** The new chat a Mod asks for, in a command's result or from a view. */
export const modNewChatRequest = z.strictObject({
  /** The id of one of the Mod's own system prompts. */
  systemPrompt: z.string().max(128).optional(),
  message: z.string().max(20_000).optional(),
});

const commandResult = z.strictObject({
  /** Shown to the person as a notification. */
  text: z.string().max(4_000).optional(),
  /** The id of one of the Mod's views to open. */
  open: z.string().max(128).optional(),
  /** Opens a new chat that the person then sends. */
  newChat: modNewChatRequest.optional(),
});

/** What one guard found in one part of a message. Nodex checks it and does the cutting. */
const guardedPart = z.strictObject({
  hide: z
    .array(z.tuple([z.number().int().min(0), z.number().int().min(0), z.string().max(64)]))
    .max(10_000),
  stop: z.string().max(500).nullable(),
});

const rewrittenMessage = z.strictObject({
  /** What the Agent reads in place of the message. */
  text: z.string().max(MAX_MESSAGE).optional(),
  /** What the Agent reads beside it, under the Mod's name. */
  note: z.string().max(MAX_NOTE).optional(),
});

const nothing = z.unknown().transform(() => null);

export const MOD_PLACES = {
  command: {
    way: "run",
    handler: "commands.<id>",
    declares: 'a command without `server` and `tool` in `"commands"`',
    doc: "The person ran the command. Returns text for a notification, or what to open.",
    budgetMs: 1_000,
    deadlineMs: 60_000,
    returns: z
      .union([z.string().transform((text) => ({ text })), commandResult])
      .nullish()
      .transform((result) => result ?? {}),
  },
  guard: {
    way: "guard",
    handler: "message.guard",
    declares: '`"message": { "guard": ["<label>", …] }`',
    doc: "A message is about to enter a chat. Hides parts of it or stops it, at once.",
    budgetMs: 500,
    deadlineMs: 3_000,
    returns: z.array(guardedPart),
  },
  rewrite: {
    way: "rewrite",
    handler: "message.rewrite",
    declares: '`"message": { "rewrite": true }`',
    doc: "A message is about to reach its Agent. Returns other words for it, a note, or nothing.",
    budgetMs: 1_000,
    deadlineMs: 90_000,
    returns: rewrittenMessage.nullish().transform((result) => result ?? {}),
  },
  chats: {
    way: "watch",
    handler: "watch.chat",
    declares: '`"watch": ["chats"]`',
    doc: "A chat started to work, waits for the person, finished or failed.",
    budgetMs: 1_000,
    deadlineMs: 60_000,
    returns: nothing,
  },
  pages: {
    way: "watch",
    handler: "watch.page",
    declares: '`"watch": ["pages"]`',
    doc: "A Page was created, changed or removed. One event covers a while of typing.",
    budgetMs: 1_000,
    deadlineMs: 60_000,
    returns: nothing,
  },
} as const satisfies Record<string, ModPlaceSpec>;

export type ModPlace = keyof typeof MOD_PLACES;
export type ModPlaceResult<Place extends ModPlace> = z.output<
  (typeof MOD_PLACES)[Place]["returns"]
>;
export type ModGuardedPart = z.infer<typeof guardedPart>;
export type ModCommandResultValue = z.input<typeof commandResult>;
export type ModRewrittenMessage = z.infer<typeof rewrittenMessage>;

/** The reference of every place, for the authoring guide. */
export const describeModPlaces = () =>
  Object.values(MOD_PLACES)
    .map(
      ({ handler, declares, doc, deadlineMs }) =>
        `- \`${handler}\`: ${doc} Has ${deadlineMs / 1_000} seconds. Needs ${declares}.`,
    )
    .join("\n");
