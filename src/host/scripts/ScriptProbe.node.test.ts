import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "../../main/platform/node/NodeServices";
import {
  HostShellEnvironment,
  inheritedHostShellEnvironment,
} from "../../main/host-runtime/HostShellEnvironment";
import { ScriptProbe, classifyScriptOutcome, live, parseScriptOutput } from "./ScriptProbe";

describe("parseScriptOutput", () => {
  it("reads empty output as nothing new", () => {
    expect(parseScriptOutput("")).toEqual({ kind: "nothing" });
    expect(parseScriptOutput(" \n\t\n")).toEqual({ kind: "nothing" });
  });

  it("takes JSON lines with a string id as records and ignores every other line", () => {
    const output = [
      "Checking Sentry…",
      '{"id":"42","title":"  TypeError\\n in  render ","url":"https://sentry.example/42","body":"stack","extra":1}',
      '{"id":"42","title":"repeated"}',
      '{"id":7}',
      '["not", "an", "object"]',
      '{"id":"   "}',
      '{"id":"43","url":"not a url"}',
      '{"id":"44"',
    ].join("\n");
    expect(parseScriptOutput(`${output}\n`)).toEqual({
      kind: "records",
      records: [
        { id: "42", title: "TypeError in render", url: "https://sentry.example/42", body: "stack" },
        { id: "43" },
      ],
      output,
    });
  });

  it("reads other output as one record identified by the hash of its text", () => {
    const text = "3 new emails\nfrom Ada";
    const result = parseScriptOutput(`\n${text}  \n`);
    expect(result).toEqual({
      kind: "records",
      records: [
        {
          id: createHash("sha256").update(text).digest("hex"),
          title: "3 new emails",
          body: text,
        },
      ],
      output: text,
    });
    // The same news printed again has the same identity, so it never fires twice.
    expect(parseScriptOutput(text)).toEqual(result);
  });
});

describe("classifyScriptOutcome", () => {
  it("reads the output of a script that exits 0", () => {
    expect(
      classifyScriptOutcome(
        { kind: "exited", code: 0, stdout: "", stdoutTruncated: false, stderr: "warning" },
        60_000,
      ),
    ).toEqual({ kind: "nothing" });
  });

  it("names how a script failed, with the end of what it wrote to stderr", () => {
    expect(
      classifyScriptOutcome(
        {
          kind: "exited",
          code: 2,
          stdout: '{"id":"ignored"}',
          stdoutTruncated: false,
          stderr: "curl: (6)\nCould not resolve host\n",
        },
        60_000,
      ),
    ).toEqual({ kind: "failed", error: "exited with status 2: curl: (6) Could not resolve host" });
    const long = `${"x".repeat(400)} the end`;
    const failed = classifyScriptOutcome(
      { kind: "exited", code: 1, stdout: "", stdoutTruncated: false, stderr: long },
      60_000,
    );
    expect(failed.kind === "failed" && failed.error).toMatch(/^exited with status 1: …x+ the end$/);
    expect(failed.kind === "failed" && Array.from(failed.error).length).toBeLessThan(340);
    expect(classifyScriptOutcome({ kind: "timed_out", stderr: "" }, 60_000)).toEqual({
      kind: "failed",
      error: "timed out after 60 s",
    });
    expect(classifyScriptOutcome({ kind: "signaled", signal: "SIGKILL", stderr: "" }, 1)).toEqual({
      kind: "failed",
      error: "stopped by SIGKILL",
    });
    expect(
      classifyScriptOutcome({ kind: "unavailable", message: "ENOENT: no such directory" }, 1),
    ).toEqual({ kind: "failed", error: "could not start: ENOENT: no such directory" });
  });
});

describe.skipIf(process.platform === "win32")("ScriptProbe", () => {
  const layer = live.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(HostShellEnvironment, inheritedHostShellEnvironment(process.env)),
      ),
    ),
  );
  const probe = (command: string, cwd: string, timeoutMs?: number) =>
    ScriptProbe.use((scripts) =>
      scripts.run({ command, cwd, ...(timeoutMs === undefined ? {} : { timeoutMs }) }),
    ).pipe(Effect.provide(layer));

  it.live("runs the command with the shell in its folder", () =>
    Effect.gen(function* () {
      const folder = mkdtempSync(join(tmpdir(), "nodex-script-probe-"));
      try {
        const records = yield* probe(
          `printf '{"id":"a","title":"First"}\\n'; printf 'id-%s\\n' "$(basename "$PWD")"`,
          folder,
        );
        expect(records).toMatchObject({ kind: "records", records: [{ id: "a", title: "First" }] });
        const failed = yield* probe("echo 'token expired' >&2; exit 3", folder);
        expect(failed).toEqual({ kind: "failed", error: "exited with status 3: token expired" });
        expect(yield* probe("true", folder)).toEqual({ kind: "nothing" });
        const missing = yield* probe("true", join(folder, "missing"));
        expect(missing.kind === "failed" && missing.error).toMatch(/^could not start: /);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }),
  );

  it.live("stops a script and its children when it runs past its time", () =>
    Effect.gen(function* () {
      const folder = mkdtempSync(join(tmpdir(), "nodex-script-probe-"));
      try {
        const result = yield* probe("echo working >&2; sleep 30 & sleep 30; wait", folder, 300);
        expect(result).toEqual({ kind: "failed", error: "timed out after 1 s: working" });
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }),
  );
});
