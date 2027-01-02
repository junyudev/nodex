// oxlint-disable-next-line typescript/triple-slash-reference -- Projects that only reach this file through an import must still see the virtual module.
/// <reference path="./mod-runtimes.d.ts" />
import { posix } from "node:path";
import * as Effect from "effect/Effect";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import {
  MOD_UI_PROGRAM_ELEMENT,
  type ModUiProgram,
  type ModUiSurface,
} from "../../shared/mods/ui/protocol";
import type { PluginAppLaunchInput } from "../../shared/agent-plugins/launch-input";
import type { ModModules } from "../../shared/mods/module-loader";
import type { PackageFiles } from "../agent-plugins/PackageFiles";

/**
 * Turns the source of a Mod's code into what its sandbox runs. Authors write TypeScript in the
 * package and build nothing; Nodex translates each file by itself and keeps its lines, so a
 * mistake is reported where the author made it.
 */

interface SourceKind {
  /** How a message to the author names it. */
  readonly noun: string;
  /** What it imports without having it in its package. */
  readonly provided: readonly string[];
  readonly imports: string;
  /** Whether it has a screen to show an image on. */
  readonly images: boolean;
}
const VIEW: SourceKind = {
  noun: "view",
  provided: ["react", "react/jsx-runtime", "@nodex/mod-ui"],
  imports: "react, @nodex/mod-ui and files in its package",
  images: true,
};
const MODULE: SourceKind = {
  noun: "background module",
  provided: ["@nodex/mod"],
  imports: "@nodex/mod and files in its package",
  images: false,
};
const SOURCE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"] as const;
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};
const LIMITS = { files: 100, sourceBytes: 1024 * 1024, assetBytes: 4 * 1024 * 1024 } as const;

export interface ModCompilation {
  readonly modules: ModModules;
  /** Mistakes that keep the code, or the part that needs the named file, from working. */
  readonly problems: readonly ModDiagnosticMessage[];
}

interface Translated {
  readonly code: string;
  readonly imports: readonly { readonly specifier: string; readonly line: number }[];
}

async function loadTranslator() {
  const [{ transform }, { init, parse }] = await Promise.all([
    import("sucrase"),
    import("es-module-lexer"),
  ]);
  await init;
  return (source: string, path: string): Translated => {
    const script = transform(source, {
      filePath: path,
      // In a .ts file, `<Value>(…)` starts a type parameter and never an element.
      transforms: path.endsWith(".ts")
        ? ["typescript"]
        : path.endsWith(".tsx")
          ? ["typescript", "jsx"]
          : ["jsx"],
      jsxRuntime: "automatic",
      production: true,
      disableESTransforms: true,
    }).code;
    const imports = parse(script)[0].flatMap((found) =>
      found.type === "import-meta" || found.specifier === undefined
        ? []
        : [
            {
              specifier: found.specifier,
              line: script.slice(0, found.importStart).split("\n").length,
            },
          ],
    );
    const { code } = transform(script, {
      filePath: path,
      transforms: ["imports"],
      disableESTransforms: true,
    });
    return { code, imports };
  };
}

/** Sucrase names the file, the message and the position in one string. */
function translationProblem(path: string, cause: unknown): ModDiagnosticMessage {
  const text = cause instanceof Error ? cause.message : String(cause);
  const [, message, line] =
    /^(?:Error transforming .*?: )?(.*?)(?:\s*\((\d+):\d+\))?$/su.exec(text) ?? [];
  return { path: line ? `${path}:${line}` : path, message: message || text };
}

function resolveImport(files: PackageFiles, from: string, specifier: string): string | undefined {
  const target = posix.normalize(posix.join(posix.dirname(from), specifier));
  if (target.startsWith("..")) return undefined;
  const candidates = [
    target,
    ...SOURCE_EXTENSIONS.map((extension) => target + extension),
    ...SOURCE_EXTENSIONS.map((extension) => `${target}/index${extension}`),
  ];
  for (const candidate of candidates) {
    const found = files.inspect(candidate);
    if (found.kind === "file") return found.path;
  }
  return undefined;
}

/** Translates an entry file and everything it imports from the package. */
const compile = Effect.fn("ModUiBundle.compile")(function* (
  { noun, provided, imports: available, images }: SourceKind,
  files: PackageFiles,
  source: string,
) {
  const translate = yield* Effect.promise(loadTranslator);
  const modules: Record<string, string> = {};
  const assets: Record<string, unknown> = {};
  const imports: Record<string, Record<string, string>> = {};
  const problems: ModDiagnosticMessage[] = [];
  const entry = posix.normalize(source);
  let sourceBytes = 0;
  let assetBytes = 0;

  const missing = files.inspect(entry).kind !== "file";
  if (missing) problems.push({ path: entry, message: `The ${noun}’s file is not in the package.` });
  const pending = missing ? [] : [entry];
  const seen = new Set(pending);
  for (const path of pending) {
    if (seen.size > LIMITS.files) {
      problems.push({ path, message: `A ${noun} can use ${LIMITS.files} files.` });
      break;
    }
    const bytes = yield* files.read(path);
    const extension = posix.extname(path).toLowerCase();
    const image = IMAGE_TYPES[extension];
    if (image || extension === ".json") {
      assetBytes += bytes.byteLength;
      if (assetBytes > LIMITS.assetBytes) {
        problems.push({
          path,
          message: `The ${noun}’s ${images ? "images and " : ""}JSON takes more than 4 MB.`,
        });
        break;
      }
      if (image) assets[path] = `data:${image};base64,${Buffer.from(bytes).toString("base64")}`;
      else
        try {
          assets[path] = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          problems.push({ path, message: "This file is not valid JSON." });
        }
      continue;
    }
    sourceBytes += bytes.byteLength;
    if (sourceBytes > LIMITS.sourceBytes) {
      problems.push({ path, message: `The ${noun}’s source takes more than 1 MB.` });
      break;
    }
    let translated: Translated;
    try {
      translated = translate(new TextDecoder().decode(bytes), path);
    } catch (cause) {
      problems.push(translationProblem(path, cause));
      continue;
    }
    modules[path] = translated.code;
    const resolved: Record<string, string> = {};
    for (const { specifier, line } of translated.imports) {
      if (provided.includes(specifier)) continue;
      const at = `${path}:${line}`;
      if (!/^\.{1,2}\//u.test(specifier)) {
        problems.push({
          path: at,
          message: `"${specifier}" is not available. A ${noun} can import ${available}.`,
        });
        continue;
      }
      const target = resolveImport(files, path, specifier);
      const kind = target ? posix.extname(target).toLowerCase() : "";
      if (!target) {
        problems.push({ path: at, message: `"${specifier}" was not found.` });
        continue;
      }
      if (
        !SOURCE_EXTENSIONS.some((known) => known === kind) &&
        kind !== ".json" &&
        !(images && IMAGE_TYPES[kind])
      ) {
        problems.push({
          path: at,
          message: `"${specifier}" cannot be imported. Import scripts${images ? ", JSON or images" : " or JSON"}.`,
        });
        continue;
      }
      resolved[specifier] = target;
      if (!seen.has(target)) {
        seen.add(target);
        pending.push(target);
      }
    }
    imports[path] = resolved;
  }
  return { modules: { entry, modules, assets, imports }, problems } satisfies ModCompilation;
});

/** Compiles a native view from its component's file. */
export const compileModUi = (files: PackageFiles, source: string) => compile(VIEW, files, source);

/** Compiles a background module from the manifest's `main`. */
export const compileModMain = (files: PackageFiles, source: string) =>
  compile(MODULE, files, source);

/** JSON that stays data inside a script element, whatever the text holds. */
const inlineJson = (value: unknown) =>
  JSON.stringify(value).replace(/[<\u2028\u2029]/gu, (character) =>
    character === "<" ? "\\u003c" : character === "\u2028" ? "\\u2028" : "\\u2029",
  );

/** The document that runs a compiled view. It shows nothing itself. */
export const modUiDocument = Effect.fn("ModUiBundle.document")(function* (
  { modules }: ModCompilation,
  surface: ModUiSurface,
  launch: PluginAppLaunchInput,
) {
  const { default: runtime } = yield* Effect.promise(() => import("virtual:nodex-mod-ui-runtime"));
  const program: ModUiProgram = {
    ...modules,
    surface,
    launch: { ...launch },
  };
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<script type="application/json" id="${MOD_UI_PROGRAM_ELEMENT}">${inlineJson(program)}</script>`,
    `<script>${runtime}</script>`,
    "</head><body></body></html>",
  ].join("");
});
