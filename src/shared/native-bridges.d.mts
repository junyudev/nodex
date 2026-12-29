export const NATIVE_BRIDGES: readonly [
  "browser-peer",
  "clipboard",
  "devicecheck",
  "location",
  "notifications",
];
export type NativeBridgeName = (typeof NATIVE_BRIDGES)[number];
export function packagedNativeBridgePath<Name extends NativeBridgeName>(
  name: Name,
): `native/nodex-${Name}.node`;
