import { createHash } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HostShellEnvironment } from "../../main/host-runtime/HostShellEnvironment";
import {
  ScriptShell,
  layer as scriptShellLayer,
  type ScriptShellOutcome,
} from "../../main/platform/node/ScriptShellNode";

/**
 * One thing a script reported. Its text is untrusted external data: callers present it as
 * evidence, never as instructions.
 */
export interface ScriptRecord {
  readonly id: string;
  readonly title?: string;
  readonly url?: string;
  readonly body?: string;
}

/** What one run of a script found. A probe never fails: a failing script is a result. */
export type ScriptProbeResult =
  | { readonly kind: "nothing" }
  | {
      readonly kind: "records";
      readonly records: readonly ScriptRecord[];
      /** Trimmed stdout, bounded to {@link SCRIPT_OUTPUT_BYTES}. */
      readonly output: string;
    }
  | {
      /** One human line, such as `exited with status 2: <stderr tail>` or `timed out after 60 s`. */
      readonly kind: "failed";
      readonly error: string;
    };

export interface ScriptProbeInput {
  readonly command: string;
  /** The folder the command runs in. */
  readonly cwd: string;
  readonly timeoutMs?: number;
}

export const SCRIPT_TIMEOUT_MS = 60_000;
export const SCRIPT_OUTPUT_BYTES = 64 * 1024;
const MAX_RECORDS = 100;
const MAX_ID_CHARS = 256;
const MAX_TITLE_CHARS = 200;
const MAX_URL_CHARS = 2048;
const MAX_BODY_CHARS = 8192;
const STDERR_TAIL_CHARS = 300;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bounded = (value: string, maximum: number) => Array.from(value).slice(0, maximum).join("");

const text = (value: unknown, maximum: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? bounded(trimmed, maximum) : undefined;
};

/** A line that is a JSON object with a string `id` is a record; anything else is not. */
function jsonRecord(line: string): ScriptRecord | null {
  if (!line.startsWith("{")) return null;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(value) || typeof value.id !== "string") return null;
  const id = value.id.trim();
  if (!id || Array.from(id).length > MAX_ID_CHARS || /\p{Cc}/u.test(id)) return null;
  const title = text(value.title, MAX_TITLE_CHARS);
  const url = text(value.url, MAX_URL_CHARS);
  const body = text(value.body, MAX_BODY_CHARS);
  return {
    id,
    ...(title && { title: title.replace(/\s+/g, " ") }),
    ...(url && !/\s/.test(url) && { url }),
    ...(body && { body }),
  };
}

/**
 * Reads what a successful script printed. Empty output is nothing new. Lines that are JSON
 * objects with a string `id` are records, and other lines are ignored; output with no such
 * line is one record whose id is the SHA-256 of its trimmed text.
 */
export function parseScriptOutput(stdout: string): ScriptProbeResult {
  const output = stdout.trim();
  if (!output) return { kind: "nothing" };
  const seen = new Set<string>();
  const records: ScriptRecord[] = [];
  for (const line of output.split(/\r?\n/)) {
    const record = jsonRecord(line.trim());
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    records.push(record);
    if (records.length === MAX_RECORDS) break;
  }
  if (records.length > 0) return { kind: "records", records, output };
  const firstLine = output.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return {
    kind: "records",
    records: [
      {
        id: createHash("sha256").update(output).digest("hex"),
        ...(firstLine && { title: bounded(firstLine.replace(/\s+/g, " "), MAX_TITLE_CHARS) }),
        body: bounded(output, MAX_BODY_CHARS),
      },
    ],
    output,
  };
}

const stderrTail = (stderr: string) => {
  const collapsed = stderr.trim().replace(/\s+/g, " ");
  const characters = Array.from(collapsed);
  return characters.length > STDERR_TAIL_CHARS
    ? `…${characters.slice(-STDERR_TAIL_CHARS).join("")}`
    : collapsed;
};

const withTail = (line: string, stderr: string) => {
  const tail = stderrTail(stderr);
  return tail ? `${line}: ${tail}` : line;
};

/** Classifies how a script ended: exit 0 reads its output; anything else is a failure line. */
export function classifyScriptOutcome(
  outcome: ScriptShellOutcome,
  timeoutMs: number,
): ScriptProbeResult {
  switch (outcome.kind) {
    case "exited":
      return outcome.code === 0
        ? parseScriptOutput(outcome.stdout)
        : { kind: "failed", error: withTail(`exited with status ${outcome.code}`, outcome.stderr) };
    case "signaled":
      return { kind: "failed", error: withTail(`stopped by ${outcome.signal}`, outcome.stderr) };
    case "timed_out":
      return {
        kind: "failed",
        error: withTail(`timed out after ${Math.ceil(timeoutMs / 1000)} s`, outcome.stderr),
      };
    case "unavailable":
      return { kind: "failed", error: `could not start: ${stderrTail(outcome.message)}` };
  }
}

/**
 * Runs one script invocation on the Host: the platform shell runs `command` in `cwd` with the
 * person's login environment, no stdin, bounded output and a timeout. Interrupting the caller
 * stops the script and everything it started.
 */
export class ScriptProbe extends Context.Service<
  ScriptProbe,
  { readonly run: (input: ScriptProbeInput) => Effect.Effect<ScriptProbeResult> }
>()("nodex/host/ScriptProbe") {}

export const live = Layer.effect(
  ScriptProbe,
  Effect.gen(function* () {
    const shell = yield* ScriptShell;
    const environment = yield* HostShellEnvironment;
    return ScriptProbe.of({
      run: Effect.fn("ScriptProbe.run")(function* (input: ScriptProbeInput) {
        const timeoutMs = input.timeoutMs ?? SCRIPT_TIMEOUT_MS;
        const outcome = yield* shell.run({
          command: input.command,
          cwd: input.cwd,
          environment: yield* environment.load,
          timeoutMs,
          maxOutputBytes: SCRIPT_OUTPUT_BYTES,
        });
        return classifyScriptOutcome(outcome, timeoutMs);
      }),
    });
  }),
).pipe(Layer.provide(scriptShellLayer));
