import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as WindowsFileHolds from "@nodex/runtime-shared/windowsFileHolds";

export type { NodeServices } from "@effect/platform-node/NodeServices";

/** The Runtime's Node capability: native services whose renames outlast Windows file holds. */
export const layer: Layer.Layer<NodeServices.NodeServices> = WindowsFileHolds.layer.pipe(
  Layer.provideMerge(NodeServices.layer),
);
