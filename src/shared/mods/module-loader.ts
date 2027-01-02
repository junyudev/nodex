/** A Mod's compiled source: CommonJS by package-relative path, and what each import means. */
export interface ModModules {
  readonly entry: string;
  /** CommonJS source by package-relative path. */
  readonly modules: Readonly<Record<string, string>>;
  /** Imported JSON and images, by path. */
  readonly assets: Readonly<Record<string, unknown>>;
  /** For each module, the path each relative import resolves to. */
  readonly imports: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export type ModModuleExports = Record<string, unknown>;
export type ModModuleFactory = (
  require: (specifier: string) => unknown,
  module: { exports: ModModuleExports },
  exports: ModModuleExports,
) => void;

/**
 * Loads a Mod's modules by what they import. Runs around the Mod's code, both in a view's sandbox
 * and in the background engine, so it uses nothing but the language.
 */
export function createModModuleLoader(
  { entry, assets, imports }: Omit<ModModules, "modules">,
  /** What a module imports without having it in its package. */
  provided: Readonly<Record<string, unknown>>,
) {
  const factories = new Map<string, ModModuleFactory>();
  const loaded = new Map<string, { exports: ModModuleExports }>();

  const resolve = (from: string, specifier: string): unknown => {
    if (Object.hasOwn(provided, specifier)) return provided[specifier];
    const path = imports[from]?.[specifier];
    if (path === undefined) throw new Error(`${from} imports "${specifier}", which was not found.`);
    return Object.hasOwn(assets, path) ? { __esModule: true, default: assets[path] } : load(path);
  };
  const load = (path: string): ModModuleExports => {
    const existing = loaded.get(path);
    if (existing) return existing.exports;
    const factory = factories.get(path);
    if (!factory) throw new Error(`${path} could not be loaded.`);
    const module = { exports: {} as ModModuleExports };
    loaded.set(path, module);
    factory((specifier) => resolve(path, specifier), module, module.exports);
    return module.exports;
  };
  return {
    define: (path: string, factory: ModModuleFactory) => void factories.set(path, factory),
    /** The entry file's default export. */
    start: () => load(entry).default,
  };
}

/** How each module's source becomes a function, without moving a line of it. */
export const modModuleFunction = (source: string) =>
  `function(require,module,exports){"use strict";${source}\n}`;
