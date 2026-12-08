import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { build } from "esbuild";
import { expect, test } from "vite-plus/test";
import { isolatedElectronArguments } from "../../scripts/isolated-run/electron-arguments";
import { electronApplicationEnvironment } from "../../scripts/isolated-run/electron-environment";
import { runCommand } from "../../scripts/tooling/process";

// GitHub Release downloads always redirect; Electron must hand each hop back for validation.
test("returns redirects and streams bodies through Electron's network stack", async ({
  signal,
}) => {
  mkdirSync(".generated", { recursive: true });
  const directory = mkdtempSync(path.resolve(".generated/update-fetch-integration-"));
  const server: Server = createServer((request, response) => {
    if (request.url === "/release/download") {
      response.writeHead(302, { location: "/assets/installer.exe" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end("installer bytes");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const entry = path.join(directory, "main.cjs");
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import { app } from "electron";
          import { electronUpdateFetch } from "./src/main/electron-update-fetch";
          app.setPath("userData", ${JSON.stringify(path.join(directory, "profile"))});
          app.whenReady().then(async () => {
            if (process.platform === "darwin") app.setActivationPolicy("accessory");
            const redirect = await electronUpdateFetch(${JSON.stringify(`${origin}/release/download`)}, {});
            const download = await electronUpdateFetch(new URL(redirect.headers.get("location"), ${JSON.stringify(origin)}).href, {});
            const aborted = await electronUpdateFetch(${JSON.stringify(`${origin}/assets/installer.exe`)}, { signal: AbortSignal.abort() })
              .then(() => "resolved", (error) => error.name);
            return { redirect: [redirect.status, redirect.headers.get("location")], download: [download.status, await download.text()], aborted };
          }).then(
            (result) => process.stdout.write(JSON.stringify(result), () => app.exit(0)),
            (error) => {
              const message = error instanceof Error ? error.stack ?? error.message : String(error);
              process.stderr.write(message, () => app.exit(1));
            },
          );
        `,
      },
      bundle: true,
      packages: "external",
      platform: "node",
      format: "cjs",
      target: "node24",
      outfile: entry,
    });
    // Launch this Main-only probe without the inspector. Playwright's injected
    // UtilityScript can read the lazy performance global while perf_hooks is
    // loading, leaving it undefined when loading Headers initializes Undici.
    let stdout = "";
    let stderr = "";
    const result = await runCommand({
      command: process.execPath,
      args: [
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        entry,
        ...isolatedElectronArguments(),
      ],
      env: electronApplicationEnvironment(process.env),
      signal,
      onStdout: (chunk) => {
        stdout += chunk;
      },
      onStderr: (chunk) => {
        stderr += chunk;
      },
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      redirect: [302, `${origin}/assets/installer.exe`],
      download: [200, "installer bytes"],
      aborted: "AbortError",
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
