import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import type { ElectronApplication } from "playwright";

/** What other processes on this Mac call the clipboard that `electron-own-clipboard.mm` creates. */
export const ownClipboardName = (application: ElectronApplication): string =>
  `nodex-test-${application.process().pid}`;

/**
 * Gives a test app on macOS a clipboard of its own, so it never replaces what the person at this
 * computer has copied, and apps of tests that run side by side do not copy over each other.
 * Elsewhere a test app uses the clipboard of its desktop session.
 */
export function ownClipboardArguments(): readonly string[] {
  if (process.platform !== "darwin") return [];
  const source = path.resolve("scripts/testing/electron-own-clipboard.mm");
  const digest = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 16);
  const module = path.resolve(".generated/test-clipboard", `${process.arch}-${digest}.node`);
  if (!existsSync(module)) {
    mkdirSync(path.dirname(module), { recursive: true });
    // Another worker may be compiling it too. A rename lets each publish a complete file.
    const compiled = `${module}.${process.pid}`;
    const options = ["-bundle", "-fobjc-arc", "-framework", "AppKit", "-o", compiled, source];
    execFileSync("/usr/bin/xcrun", ["clang++", ...options], { stdio: "inherit" });
    renameSync(compiled, module);
  }
  return ["-r", module];
}
