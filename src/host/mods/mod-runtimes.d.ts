/** The code around a Mod's own, each built into one script by `config/mod-runtimes.ts`. */

/** `packages/mod-ui`, around a native view. */
declare module "virtual:nodex-mod-ui-runtime" {
  const script: string;
  export default script;
}

/** `packages/mod`, around a background module. */
declare module "virtual:nodex-mod-runtime" {
  const script: string;
  export default script;
}
