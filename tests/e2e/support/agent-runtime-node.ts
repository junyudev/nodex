import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Writes the Node that runs Agent execution with `fixture` loaded into it first, so a test can
 * watch or hold that process from inside. Pass the returned path as
 * `NODEX_TEST_AGENT_RUNTIME_NODE_EXECUTABLE`.
 */
export function writeAgentRuntimeNode(file: string, fixture: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  const loaded = path.resolve("tests/e2e/fixtures", fixture);
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${quote(process.execPath)} --require ${quote(loaded)} "$@"\n`,
    { mode: 0o755 },
  );
  return file;
}
