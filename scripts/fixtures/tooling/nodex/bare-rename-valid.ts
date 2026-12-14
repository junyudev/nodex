import { renamePath, renamePathSync } from "@nodex/agent-runtime/windows-file-holds";

const sessions = { rename: (_id: string, _title: string) => undefined };

export async function publish(staged: string, target: string): Promise<void> {
  renamePathSync(staged, target);
  await renamePath(staged, target);
  sessions.rename("session", "title");
}
