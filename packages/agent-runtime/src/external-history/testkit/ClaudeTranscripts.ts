import { randomUUID } from "node:crypto";

type Block = Readonly<Record<string, unknown>> & { readonly type: string };

/** Writes the lines Claude Code would, so tests and seeded homes never need a real conversation. */
export function claudeTranscript(
  options: {
    readonly sessionId?: string;
    readonly cwd?: string;
    readonly branch?: string;
    readonly startAt?: number;
  } = {},
) {
  const sessionId = options.sessionId ?? randomUUID();
  const lines: string[] = [];
  let at = options.startAt ?? Date.parse("2026-10-01T08:00:00.000Z");
  let parent: string | null = null;
  const raw = (value: Readonly<Record<string, unknown>>) => {
    lines.push(JSON.stringify({ ...value, sessionId }));
  };
  const write = (
    type: string,
    body: Readonly<Record<string, unknown>>,
    extra: Readonly<Record<string, unknown>> = {},
  ) => {
    const uuid = randomUUID();
    raw({
      parentUuid: parent,
      isSidechain: false,
      type,
      ...body,
      uuid,
      timestamp: new Date(at).toISOString(),
      userType: "external",
      entrypoint: "cli",
      cwd: options.cwd ?? "/w",
      version: "2.1.0",
      gitBranch: options.branch ?? "main",
      ...extra,
    });
    at += 1000;
    parent = uuid;
    return uuid;
  };
  const entry = (
    role: "user" | "assistant",
    content: string | readonly Block[],
    extra: Readonly<Record<string, unknown>> = {},
    model = "claude-opus-5-5",
  ) =>
    write(
      role,
      {
        message:
          role === "user"
            ? { role, content }
            : {
                id: `msg_${randomUUID()}`,
                type: "message",
                role,
                model,
                content: typeof content === "string" ? [{ type: "text", text: content }] : content,
              },
      },
      extra,
    );
  return {
    sessionId,
    lines,
    raw,
    entry,
    prompt: (text: string, extra?: Readonly<Record<string, unknown>>) => entry("user", text, extra),
    answer: (...blocks: readonly Block[]) => entry("assistant", blocks),
    toolResult: (text: string) =>
      entry("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: text }], {
        toolUseResult: { stdout: text },
      }),
    /** Typed while the Agent was working. Claude Code stores it beside the turn. */
    queued: (prompt: string, commandMode: "prompt" | "task-notification") =>
      write("attachment", { attachment: { type: "queued_command", prompt, commandMode } }),
    text: () => `${lines.join("\n")}\n`,
  };
}
