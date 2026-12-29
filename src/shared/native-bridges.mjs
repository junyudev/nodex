/**
 * The modules Main loads into its own process on macOS, each built from `native/macos-<name>`.
 * Building, packaging, signing, provenance and the packaged checks all go by this list.
 */
export const NATIVE_BRIDGES = Object.freeze([
  "browser-peer",
  "clipboard",
  "devicecheck",
  "location",
  "notifications",
]);

/** Where the packaged app keeps one, below its Resources. */
export const packagedNativeBridgePath = (name) => `native/nodex-${name}.node`;
