import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";

import {
  claudeConversationTitle,
  emptyClaudeConversation,
  readClaudeConversation,
  type ClaudeConversationState,
  type ConversationItem,
} from "./ClaudeConversation.ts";
import { claudeTranscript } from "./testkit/ClaudeTranscripts.ts";

const read = (
  lines: readonly string[],
  from: ClaudeConversationState = emptyClaudeConversation(),
  options = { resumed: false },
) => {
  const conversation = readClaudeConversation(from, options);
  for (const line of lines) conversation.line(Buffer.from(line));
  const result = conversation.finish();
  let items: ConversationItem[] = [];
  for (const change of result.changes)
    items = change.kind === "append" ? [...items, ...change.items] : items.slice(0, change.kept);
  return { ...result, items };
};
const said = (items: readonly ConversationItem[]) => items.map(({ role, text }) => [role, text]);

describe("Claude Code conversations", () => {
  it("keeps what was said and done, and leaves out what Claude Code recorded around it", () => {
    const chat = claudeTranscript();
    const first = chat.prompt("<system-reminder>hidden</system-reminder>Why is the build slow?");
    const answer = chat.answer(
      { type: "thinking", thinking: "private reasoning" },
      { type: "text", text: "The cache is cold." },
      { type: "tool_use", name: "Bash", input: { command: "vp run build" } },
      { type: "tool_use", name: "Edit", input: { file_path: "/w/vite.ts", new_string: "secret" } },
      { type: "tool_use", name: "Grep", input: { pattern: "cache" } },
    );
    chat.toolResult("tool output is not searchable");
    chat.entry("user", "<local-command-stdout>noise</local-command-stdout>");
    chat.entry("user", "Caveat: generated", { isMeta: true });
    chat.entry("user", "Summary of everything so far", { isCompactSummary: true });
    chat.entry("user", "<task-notification>done</task-notification>", {
      origin: { kind: "task-notification" },
    });
    chat.entry("user", "[Request interrupted by user for tool use]");
    chat.entry("user", "from a subagent", { isSidechain: true });
    chat.entry("assistant", "API Error: overloaded", {}, "<synthetic>");
    chat.prompt("<command-name>/review</command-name><command-args>src</command-args>");
    chat.queued("also check the lockfile", "prompt");
    chat.queued("a background task ended", "task-notification");

    const { items, state } = read(chat.lines);
    expect(said(items)).toEqual([
      ["user", "Why is the build slow?"],
      ["assistant", "The cache is cold."],
      ["command_execution", "vp run build"],
      ["file_change", "/w/vite.ts"],
      ["user", "/review src"],
      ["user", "also check the lockfile"],
    ]);
    // An import names messages and blocks the same way, so a hit can be shown in the copy.
    expect(items.slice(0, 3).map(({ itemId }) => itemId)).toEqual([
      first,
      `${answer}:1`,
      `${answer}:2`,
    ]);
    expect(state).toMatchObject({ cwd: "/w", branch: "main", kept: 6 });
  });

  it("prefers a chosen title, then a generated one, then the first prompt", () => {
    const chat = claudeTranscript();
    chat.prompt("Fix the\nlogin form");
    expect(claudeConversationTitle(read(chat.lines).state)).toBe("Fix the login form");
    chat.raw({ type: "ai-title", aiTitle: "Login form fix" });
    expect(claudeConversationTitle(read(chat.lines).state)).toBe("Login form fix");
    chat.raw({ type: "custom-title", customTitle: "Login" });
    chat.raw({ type: "ai-title", aiTitle: "Later title" });
    expect(claudeConversationTitle(read(chat.lines).state)).toBe("Login");
  });

  it("drops the turns a person rewound, in one reading and across two", () => {
    const chat = claudeTranscript();
    chat.prompt("one");
    const answer = chat.answer({ type: "text", text: "first answer" });
    chat.prompt("two");
    chat.answer({ type: "text", text: "abandoned answer" });
    const before = read(chat.lines);
    const seen = chat.lines.length;
    chat.prompt("two, reworded", { parentUuid: answer });
    expect(said(read(chat.lines).items)).toEqual([
      ["user", "one"],
      ["assistant", "first answer"],
      ["user", "two, reworded"],
    ]);

    const later = read(chat.lines.slice(seen), before.state, { resumed: true });
    expect(later.lost).toBe(false);
    expect(later.changes).toEqual([
      { kind: "rewind", kept: 2 },
      { kind: "append", items: [expect.objectContaining({ text: "two, reworded" })] },
    ]);
  });

  it("asks for a whole reading when a rewind goes back further than it remembers", () => {
    const chat = claudeTranscript();
    const opening = chat.prompt("opening");
    for (let index = 0; index < 80; index++) chat.answer({ type: "text", text: `step ${index}` });
    const { state } = read(chat.lines);
    const seen = chat.lines.length;
    chat.prompt("start over", { parentUuid: opening });
    expect(read(chat.lines.slice(seen), state, { resumed: true }).lost).toBe(true);
    expect(said(read(chat.lines).items)).toEqual([
      ["user", "opening"],
      ["user", "start over"],
    ]);
  });
});
