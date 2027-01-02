// oxlint-disable-next-line typescript/triple-slash-reference -- Projects that only reach this file through an import must still see the virtual module.
/// <reference path="./mod-ui-runtime.d.ts" />
import { posix } from "node:path";
import * as Effect from "effect/Effect";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import {
  MOD_UI_PROGRAM_ELEMENT,
  type ModUiProgram,
  type ModUiSurface,
} from "../../shared/mods/ui/protocol";
import type { PluginAppLaunchInput } from "../../shared/agent-plugins/launch-input";
import type { PackageFiles } from "../agent-plugins/PackageFiles";

/**
 * Turns the source of a Mod's native view into one document for its sandbox. Authors write
 * TypeScript and JSX in the package and build nothing; Nodex translates each file by itself and
 * keeps its lines, so a mistake is reported where the author made it.
 */

/** What a view imports without having it in its package. */
const PROVIDED: ReadonlySet<string> = new Set(["react", "react/jsx-runtime", "@nodex/mod-ui"]);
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

type Modules = Pick<ModUiProgram, "entry" | "modules" | "assets" | "imports">;
export interface ModUiCompilation {
  readonly modules: Modules;
  /** Mistakes that keep the view, or the part that needs the named file, from working. */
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
    const typed = /\.tsx?$/u.test(path);
    const script = transform(source, {
      filePath: path,
      transforms: typed ? ["typescript", "jsx"] : ["jsx"],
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

/** Translates a view's entry file and everything it imports from the package. */
export const compileModUi = Effect.fn("ModUiBundle.compile")(function* (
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
  if (missing) problems.push({ path: entry, message: "The view’s file is not in the package." });
  const pending = missing ? [] : [entry];
  const seen = new Set(pending);
  for (const path of pending) {
    if (seen.size > LIMITS.files) {
      problems.push({ path, message: `A view can use ${LIMITS.files} files.` });
      break;
    }
    const bytes = yield* files.read(path);
    const extension = posix.extname(path).toLowerCase();
    const image = IMAGE_TYPES[extension];
    if (image || extension === ".json") {
      assetBytes += bytes.byteLength;
      if (assetBytes > LIMITS.assetBytes) {
        problems.push({ path, message: "The view’s images and JSON take more than 4 MB." });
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
      problems.push({ path, message: "The view’s source takes more than 1 MB." });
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
      if (PROVIDED.has(specifier)) continue;
      const at = `${path}:${line}`;
      if (!/^\.{1,2}\//u.test(specifier)) {
        problems.push({
          path: at,
          message: `"${specifier}" is not available. A view can import react, @nodex/mod-ui and files in its package.`,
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
        !IMAGE_TYPES[kind]
      ) {
        problems.push({
          path: at,
          message: `"${specifier}" cannot be imported. Import scripts, JSON or images.`,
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
  return { modules: { entry, modules, assets, imports }, problems } satisfies ModUiCompilation;
});

/** JSON that stays data inside a script element, whatever the text holds. */
const inlineJson = (value: unknown) =>
  JSON.stringify(value).replace(/[<\u2028\u2029]/gu, (character) =>
    character === "<" ? "\\u003c" : character === "\u2028" ? "\\u2028" : "\\u2029",
  );

/** The document that runs a compiled view. It shows nothing itself. */
export const modUiDocument = Effect.fn("ModUiBundle.document")(function* (
  { modules }: ModUiCompilation,
  surface: ModUiSurface,
  launch: PluginAppLaunchInput,
  stored?: ModUiProgram["stored"],
) {
  const { default: runtime } = yield* Effect.promise(() => import("virtual:nodex-mod-ui-runtime"));
  const program: ModUiProgram = {
    ...modules,
    surface,
    launch: { ...launch },
    ...(stored && { stored }),
  };
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<script type="application/json" id="${MOD_UI_PROGRAM_ELEMENT}">${inlineJson(program)}</script>`,
    `<script>${runtime}</script>`,
    "</head><body></body></html>",
  ].join("");
});
