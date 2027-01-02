import { resolve } from "path";
import { defineConfig, type UserConfig } from "electron-vite";
import type { BuildEnvironmentOptions, Plugin, Rollup } from "vite";
import { createExcalidrawFontAssetPlugins } from "./excalidraw-font-assets";
import { createStartupShellHtmlPlugin } from "./startup-shell-html";
import { createTypographyBootstrapHtmlPlugin } from "./typography-bootstrap";
import { resolveNodexAccountBuildConfiguration } from "./nodex-account-build";
import { rendererCodeSplitting, resolveRendererChunkFileName } from "./renderer-manual-chunks";
import {
  createRendererVitePlugins,
  rendererViteCss,
  rendererViteOptimizeDeps,
  rendererViteResolve,
  rendererViteWorker,
} from "./renderer-vite-shared";
import { buildTopLevelRendererCsp } from "../src/shared/app-renderer-policy";
import { createSentryPlugins, shouldEmitSentrySourceMaps } from "./sentry-build";
import { modRuntimesPlugin } from "./mod-runtimes";

const repositoryRoot = resolve(__dirname, "..");

function enforceSelfContainedSandboxedPreloads(): Plugin {
  return {
    name: "nodex:self-contained-sandboxed-preloads",
    generateBundle(_outputOptions, bundle) {
      const chunks = Object.values(bundle).filter(
        (output): output is Rollup.OutputChunk => output.type === "chunk",
      );
      const emittedChunkNames = new Set(chunks.map((chunk) => chunk.fileName));
      const internalImports = chunks.flatMap((chunk) =>
        [...chunk.imports, ...chunk.dynamicImports]
          .filter((dependency) => emittedChunkNames.has(dependency))
          .map((dependency) => `${chunk.fileName} -> ${dependency}`),
      );
      const auxiliaryChunks = chunks
        .filter((chunk) => !chunk.isEntry)
        .map((chunk) => chunk.fileName);
      const splitOutputs = [...new Set([...internalImports, ...auxiliaryChunks])];
      if (splitOutputs.length === 0) return;

      this.error(
        "Sandboxed Electron preload entries must be self-contained; " +
          `the sandbox preload loader cannot load emitted chunks: ${splitOutputs.join(", ")}`,
      );
    },
  };
}

function createRendererDevelopmentCspPlugin(): Plugin {
  return {
    name: "nodex:renderer-development-csp",
    configureServer(server) {
      server.httpServer?.once("listening", () => {
        const developmentOrigin =
          server.resolvedUrls?.local[0] ?? server.resolvedUrls?.network[0] ?? null;
        if (!developmentOrigin) return;

        server.config.server.headers = {
          ...(server.config.server.headers ?? {}),
          "Content-Security-Policy": buildTopLevelRendererCsp({
            mode: "development",
            developmentOrigin,
          }),
        };
      });
    },
  };
}

function createRendererProductionCspPlugin(): Plugin {
  return {
    name: "nodex:renderer-production-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: () => [
        {
          tag: "meta",
          attrs: {
            "http-equiv": "Content-Security-Policy",
            content: buildTopLevelRendererCsp({ mode: "production" }),
          },
          injectTo: "head",
        },
      ],
    },
  };
}

function isKnownYProsemirrorAwarenessTypeImportWarning(warning: Rollup.RollupLog): boolean {
  const importer = warning.ids?.[0]?.replaceAll("\\", "/");

  return (
    warning.code === "UNUSED_EXTERNAL_IMPORT" &&
    warning.exporter === "y-protocols/awareness" &&
    warning.names?.length === 1 &&
    warning.names[0] === "Awareness" &&
    warning.ids?.length === 1 &&
    importer?.endsWith("/node_modules/y-prosemirror/src/plugins/cursor-plugin.js") === true
  );
}

/**
 * One non-ASCII character makes V8 hold a whole script's source as two-byte text, doubling the
 * memory of every large bundle a process keeps loaded. Escaping keeps the sources one-byte.
 */
const ASCII_OUTPUT = { charset: "ascii" } as const;

export default defineConfig(async ({ command, mode }): Promise<UserConfig> => {
  const productionBuild = command === "build" && mode !== "development";
  const buildOptimization = {
    minify: productionBuild ? "oxc" : false,
    sourcemap: productionBuild || shouldEmitSentrySourceMaps() ? "hidden" : false,
  } satisfies Pick<BuildEnvironmentOptions, "minify" | "sourcemap">;

  return {
    main: {
      resolve: {
        alias: {
          "#search-kernel-asset": resolve(
            repositoryRoot,
            "crates/nodex-search-kernel/generated/nodex_search_kernel_bg.wasm?asset",
          ),
          "#engine-wasm-asset": resolve(
            repositoryRoot,
            "packages/mod/node_modules/quickjs-wasi/quickjs.wasm?asset",
          ),
        },
      },
      define: {
        __NODEX_ACCOUNT_CONFIGURATION__: JSON.stringify(
          resolveNodexAccountBuildConfiguration(process.env),
        ),
      },
      plugins: [modRuntimesPlugin(), ...createSentryPlugins()],
      build: {
        // Bundle the card catalog so Main loads it like the App's other locale chunks.
        externalizeDeps: { exclude: ["@nodex/insights-cards"] },
        ...buildOptimization,
        rollupOptions: {
          input: {
            bootstrap: resolve(repositoryRoot, "src/main/bootstrap.ts"),
            "main-process": resolve(repositoryRoot, "src/main/main-process.ts"),
            serve: resolve(repositoryRoot, "src/host/serve-entry.ts"),
            "chat-search-worker": resolve(repositoryRoot, "src/main/chat-search-worker/entry.ts"),
            "claude-native-worker": resolve(
              repositoryRoot,
              "src/main/claude-native-worker/entry.ts",
            ),
            "file-index-worker": resolve(repositoryRoot, "src/main/file-index-worker/entry.ts"),
            "git-worker": resolve(repositoryRoot, "src/main/git-worker/entry.ts"),
            "mod-worker": resolve(repositoryRoot, "src/host/mod-worker/entry.ts"),
            "process-telemetry-worker": resolve(
              repositoryRoot,
              "src/main/process-telemetry/worker-entry.ts",
            ),
            "worktree-worker": resolve(repositoryRoot, "src/main/worktree-worker/entry.ts"),
          },
          onwarn(warning, defaultHandler) {
            if (isKnownYProsemirrorAwarenessTypeImportWarning(warning)) return;
            defaultHandler(warning);
          },
          output: {
            ...ASCII_OUTPUT,
            keepNames: productionBuild,
            entryFileNames: "[name].js",
            chunkFileNames: "[name]-[hash].js",
          },
        },
      },
    },
    preload: {
      plugins: [enforceSelfContainedSandboxedPreloads(), ...createSentryPlugins()],
      build: {
        // Sandboxed preload loaders cannot require shared chunks, including name helpers.
        isolatedEntries: true,
        externalizeDeps: false,
        ...buildOptimization,
        rollupOptions: {
          input: {
            "browser-guest": resolve(repositoryRoot, "src/preload/browser-guest.ts"),
            "global-dictation": resolve(repositoryRoot, "src/preload/global-dictation.ts"),
            index: resolve(repositoryRoot, "src/preload/index.ts"),
            "mcp-app-sandbox-guest": resolve(
              repositoryRoot,
              "src/preload/mcp-app-sandbox-guest.ts",
            ),
          },
          output: { ...ASCII_OUTPUT, keepNames: productionBuild },
        },
      },
    },
    renderer: {
      server: {
        host: "localhost",
        port: process.env.NODEX_DEV_RENDERER_PORT
          ? Number(process.env.NODEX_DEV_RENDERER_PORT)
          : 51284,
        strictPort: true,
        // POSIX app/icon resources use /@fs; Windows resources use app://fs across drives.
        fs: { strict: false },
        headers: {
          "Content-Security-Policy": buildTopLevelRendererCsp({
            mode: "development",
          }),
        },
      },
      root: resolve(repositoryRoot, "src/renderer"),
      build: {
        ...buildOptimization,
        rollupOptions: {
          input: {
            index: resolve(repositoryRoot, "src/renderer/index.html"),
          },
          output: {
            ...ASCII_OUTPUT,
            keepNames: productionBuild,
            chunkFileNames(chunk) {
              return resolveRendererChunkFileName(chunk.moduleIds);
            },
            codeSplitting: rendererCodeSplitting,
          },
        },
      },
      resolve: rendererViteResolve,
      plugins: [
        createStartupShellHtmlPlugin(),
        createTypographyBootstrapHtmlPlugin(),
        createRendererDevelopmentCspPlugin(),
        createRendererProductionCspPlugin(),
        ...createExcalidrawFontAssetPlugins(),
        ...(await createRendererVitePlugins()),
        ...createSentryPlugins(),
      ],
      optimizeDeps: rendererViteOptimizeDeps,
      css: rendererViteCss,
      worker: rendererViteWorker,
    },
  };
});
