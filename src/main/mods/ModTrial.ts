import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ModBackground, type ModTrialRun } from "../../host/mods/ModBackground";
import { ModMessages } from "../../host/mods/ModMessages";
import type { ModWatch } from "../../shared/mods/manifest";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import type { ModStoredValues } from "../../shared/mods/storage";
import { ModAuthoring } from "./ModAuthoring";

/** Stands for the chat or Page that a sample is about. */
const SAMPLE_ID = "sample";

export interface ModTrialInput {
  readonly id: string;
  readonly command?: string;
  readonly message?: string;
  readonly event?: { readonly watch: ModWatch; readonly type: string; readonly title: string };
  readonly context?: {
    readonly page?: { readonly title: string; readonly markdown: string };
    readonly chat?: { readonly sessionId: string };
    readonly project?: { readonly projectId: string };
  };
  readonly language?: string;
  readonly stored?: ModStoredValues;
}

export interface ModTrialResult {
  /** What the function returned, or what the Agent would receive. Null when it failed. */
  readonly result: unknown;
  /** What the Mod would keep afterwards. */
  readonly stored: ModStoredValues;
  readonly logs: readonly string[];
  readonly problems: readonly ModDiagnosticMessage[];
}

/**
 * Runs one function of a Developing Mod for the Agent that writes it. Nothing is sent or kept.
 * What the module asks for is real: its servers, its Nodex tools and the person's writing model.
 */
export const make = Effect.gen(function* () {
  const background = Option.getOrUndefined(yield* Effect.serviceOption(ModBackground));
  const messages = Option.getOrUndefined(yield* Effect.serviceOption(ModMessages));
  const authoring = Option.getOrUndefined(yield* Effect.serviceOption(ModAuthoring));
  if (!background || !messages || !authoring) return null;

  return Effect.fn("ModTrial.run")(function* (input: ModTrialInput) {
    const { id, command, message, event, context = {}, language } = input;
    const developing = (yield* authoring.list).some(
      ({ record }) => record.id === id && record.source.kind === "develop",
    );
    if (!developing)
      return yield* Effect.fail({
        message: "Try a Mod you are writing. Load its folder with develop first.",
      });
    const mod = (yield* background.all).find((enabled) => enabled.id === id);
    if (!mod)
      return yield* Effect.fail({
        message: 'The Mod has no "main" Nodex can read, or it is turned off. See its diagnostics.',
      });
    const { manifest } = mod;
    const undeclared =
      (command !== undefined &&
        !manifest.commands.some(
          (declared) => declared.id === command && declared.server === undefined,
        ) &&
        `a command "${command}" without a server`) ||
      (message !== undefined && !manifest.message && "a message part") ||
      (event && !manifest.watch?.includes(event.watch) && `"${event.watch}" in watch`);
    if (undeclared)
      return yield* Effect.fail({ message: `The Mod's mod.json does not declare ${undeclared}.` });

    const stored = new Map(Object.entries(input.stored ?? {}));
    const logs: string[] = [];
    const problems: ModDiagnosticMessage[] = [];
    const trial: ModTrialRun = {
      stored: input.stored ?? {},
      language,
      store: (key, value) =>
        void (value === undefined ? stored.delete(key) : stored.set(key, value)),
      log: (line) => void logs.push(line),
      problem: (problem) => void problems.push(problem),
    };
    const options = { projectId: null, trial };
    const result = yield* Effect.gen(function* () {
      if (message !== undefined) return yield* messages.trial(mod, message, trial);
      if (command !== undefined) {
        const given = {
          ...context,
          ...(context.page && { page: { id: SAMPLE_ID, ...context.page } }),
        };
        return yield* background.run(
          mod,
          "command",
          { id: command, context: given },
          { ...options, cause: "person" },
        );
      }
      if (!event) return null;
      const { watch, type, title } = event;
      const about = { id: SAMPLE_ID, title, projectId: null };
      return yield* background.run(
        mod,
        watch,
        { type, [watch === "chats" ? "chat" : "page"]: about },
        { ...options, cause: "event" },
      );
    }).pipe(Effect.orElseSucceed(() => null));
    return { result, stored: Object.fromEntries(stored), logs, problems } satisfies ModTrialResult;
  });
});
