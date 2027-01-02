/** Builds one Swift helper from `resources/macos` into the development runtime. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { swiftTargetForNativeRuntime } from "./native-runtime-manifest";

const HELPERS = ["nodex-appshot-helper", "nodex-dictation-helper", "nodex-picture-reader"] as const;

function main(): void {
  const helper = HELPERS.find((name) => name === process.argv[2]);
  if (!helper || process.argv.length !== 3) {
    throw new Error(`usage: build-macos-helper <${HELPERS.join(" | ")}>`);
  }
  if (process.platform !== "darwin") return;
  if (process.arch !== "arm64") throw new Error(`Unsupported macOS architecture: ${process.arch}`);

  const sourcePath = path.resolve("resources/macos", `${helper}.swift`);
  const outputPath = path.resolve(".generated/dev-runtime/bin", helper);
  const target = swiftTargetForNativeRuntime(process.arch);
  const sourceSha256 = createHash("sha256").update(readFileSync(sourcePath)).digest("hex");
  const stamp = `${JSON.stringify({ target, sourceSha256 }, null, 2)}\n`;
  const stampPath = `${outputPath}.build.json`;
  if (existsSync(outputPath) && existsSync(stampPath) && readFileSync(stampPath, "utf8") === stamp)
    return;

  const outputDirectory = path.dirname(outputPath);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o755 });
  const temporaryDirectory = mkdtempSync(path.join(outputDirectory, `.${helper}-`));
  const temporaryBinary = path.join(temporaryDirectory, "helper");
  try {
    execFileSync(
      "xcrun",
      ["swiftc", "-O", "-parse-as-library", "-target", target, sourcePath, "-o", temporaryBinary],
      { stdio: "inherit" },
    );
    chmodSync(temporaryBinary, 0o755);
    rmSync(outputPath, { force: true });
    renameSync(temporaryBinary, outputPath);
    writeFileSync(stampPath, stamp, { mode: 0o644 });
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

main();
