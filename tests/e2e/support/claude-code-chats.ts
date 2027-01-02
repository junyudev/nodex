import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { claudeTranscript } from "../../../packages/agent-runtime/src/external-history/testkit/ClaudeTranscripts";

const DAY = 86_400_000;
const text = (value: string) => ({ type: "text", text: value });
const bash = (command: string) => ({
  type: "tool_use",
  id: `toolu_${command.length}`,
  name: "Bash",
  input: { command, description: "Run a command" },
});
const edit = (file: string) => ({
  type: "tool_use",
  id: `toolu_${file.length}`,
  name: "Edit",
  input: { file_path: file, old_string: "a", new_string: "b" },
});

/**
 * Invented conversations in the files Claude Code keeps, for a home that stands in for a person's
 * own. `folder` must exist and `missingFolder` must not.
 */
export async function writeClaudeCodeChats(input: {
  readonly claudeHome: string;
  readonly folder: string;
  readonly missingFolder: string;
  readonly nowMs: number;
}) {
  const write = async (chat: ReturnType<typeof claudeTranscript>, cwd: string) => {
    const folder = path.join(input.claudeHome, "projects", cwd.replaceAll(/[^a-zA-Z0-9]/gu, "-"));
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, `${chat.sessionId}.jsonl`);
    await writeFile(file, chat.text());
    return { file, sessionId: chat.sessionId };
  };
  const chat = (cwd: string, daysAgo: number, branch = "main") =>
    claudeTranscript({ cwd, branch, startAt: input.nowMs - daysAgo * DAY });

  const uploads = chat(input.folder, 2, "fix-upload-expiry");
  uploads.prompt(
    "Large uploads fail for people on slow connections. The server log only says 403. Can you find out why?",
  );
  uploads.answer(
    text("I'll trace an upload from the client to storage and look for where a 403 can come from."),
    bash("rg -n 'presign|uploadUrl' src"),
  );
  uploads.toolResult("src/uploads/presign.ts:14: expiresIn: 60");
  uploads.answer(bash("sed -n 1,80p src/uploads/presign.ts"));
  uploads.toolResult("export const presign = …");
  uploads.answer(
    text(
      [
        "The presigned URL expires before a slow upload starts its last part.",
        "",
        "- `presign.ts` signs every part up front, with **60 seconds** to use them.",
        "- A 2 GB file over 20 Mbit/s needs about 14 minutes, so later parts are refused with 403.",
        "",
        "Two ways to fix it:",
        "",
        "1. Sign each part right before it is sent. Nothing stays valid for long.",
        "2. Sign for an hour. It is one line, but a leaked URL then works for an hour too.",
        "",
        "I'd sign per part.",
      ].join("\n"),
    ),
  );
  uploads.prompt("Agreed, sign per part. Keep the retry behaviour as it is.");
  uploads.answer(edit(path.join(input.folder, "src/uploads/presign.ts")));
  uploads.answer(edit(path.join(input.folder, "src/uploads/multipart.ts")));
  uploads.answer(bash("pnpm vitest run src/uploads"));
  uploads.toolResult("Test Files  3 passed");
  uploads.answer(
    text(
      "Each part is now signed just before it is sent, and a part that is retried gets a fresh URL. The three upload tests pass, and I added one that lets the first URL expire.",
    ),
  );

  const invoices = chat(input.missingFolder, 9);
  invoices.prompt("Write a script that turns the bank's CSV export into our invoice format.");
  invoices.answer(
    text(
      "The export is in Windows-1252 and uses a semicolon between fields, so I'll decode it before parsing. Amounts use a decimal comma.",
    ),
  );
  invoices.prompt("It drops the last row when the file has no trailing newline.");
  invoices.answer(
    edit(path.join(input.missingFolder, "import.py")),
    text("The parser now flushes the last row at the end of the file."),
  );

  const migration = chat(input.folder, 16, "session-tokens");
  migration.prompt("把登录会话从 JWT 换成服务端会话，旧的令牌要能平滑过渡。");
  migration.answer(
    text(
      "建议分两步：先同时接受两种令牌，并在每次请求时把旧的 JWT 换成服务端会话；等 30 天过期窗口结束后，再删除 JWT 的校验。这样没有人会被强制退出。",
    ),
  );

  const long = chat(input.folder, 30, "changelog-site");
  long.prompt("Let's build the changelog site step by step.");
  for (let step = 1; step <= 140; step++) {
    long.answer(text(`Step ${step} is done. The page for release ${step} renders.`));
    long.prompt(
      step === 70 ? "Use a serif face for the pull quotes." : `Continue with step ${step + 1}.`,
    );
  }
  long.answer(text("Every release has its page."));

  const removed = chat(input.folder, 45);
  removed.prompt("Why does the nightly backup skip the attachments bucket?");
  removed.answer(
    text(
      "The backup role can list the bucket but not read its objects, and the script logs a refused read as a skipped file. Granting `s3:GetObject` fixes it.",
    ),
  );

  return {
    uploads: await write(uploads, input.folder),
    invoices: await write(invoices, input.missingFolder),
    migration: await write(migration, input.folder),
    long: await write(long, input.folder),
    removed: await write(removed, input.folder),
  };
}
