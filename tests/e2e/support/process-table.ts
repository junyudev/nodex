import { execFileSync } from "node:child_process";

/**
 * Every process on this computer, one line each, for finding a harness's own children. Command
 * lines alone can pass Node's 1 MiB default on a computer running many Agents.
 */
export const readProcessTable = (columns: string): string[] =>
  execFileSync("/bin/ps", ["-axo", columns], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\n");
