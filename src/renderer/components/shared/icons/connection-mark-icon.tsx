import type { ConnectionMark } from "../../../../shared/connection-marks";
import weaveDark from "@/assets/connection-marks/weave-dark.svg?url&no-inline";
import weaveLight from "@/assets/connection-marks/weave-light.svg?url&no-inline";
import barsDark from "@/assets/connection-marks/bars-dark.svg?url&no-inline";
import barsLight from "@/assets/connection-marks/bars-light.svg?url&no-inline";
import latticeDark from "@/assets/connection-marks/lattice-dark.svg?url&no-inline";
import latticeLight from "@/assets/connection-marks/lattice-light.svg?url&no-inline";
import ringsDark from "@/assets/connection-marks/rings-dark.svg?url&no-inline";
import ringsLight from "@/assets/connection-marks/rings-light.svg?url&no-inline";
import ringDark from "@/assets/connection-marks/ring-dark.svg?url&no-inline";
import ringLight from "@/assets/connection-marks/ring-light.svg?url&no-inline";
import trefoilDark from "@/assets/connection-marks/trefoil-dark.svg?url&no-inline";
import trefoilLight from "@/assets/connection-marks/trefoil-light.svg?url&no-inline";
import bightDark from "@/assets/connection-marks/bight-dark.svg?url&no-inline";
import bightLight from "@/assets/connection-marks/bight-light.svg?url&no-inline";
import arcsDark from "@/assets/connection-marks/arcs-dark.svg?url&no-inline";
import arcsLight from "@/assets/connection-marks/arcs-light.svg?url&no-inline";
import loopDark from "@/assets/connection-marks/loop-dark.svg?url&no-inline";
import loopLight from "@/assets/connection-marks/loop-light.svg?url&no-inline";
import claspDark from "@/assets/connection-marks/clasp-dark.svg?url&no-inline";
import claspLight from "@/assets/connection-marks/clasp-light.svg?url&no-inline";
import pentaDark from "@/assets/connection-marks/penta-dark.svg?url&no-inline";
import pentaLight from "@/assets/connection-marks/penta-light.svg?url&no-inline";
import ropeDark from "@/assets/connection-marks/rope-dark.svg?url&no-inline";
import ropeLight from "@/assets/connection-marks/rope-light.svg?url&no-inline";
import nestedDark from "@/assets/connection-marks/nested-dark.svg?url&no-inline";
import nestedLight from "@/assets/connection-marks/nested-light.svg?url&no-inline";
import threadDark from "@/assets/connection-marks/thread-dark.svg?url&no-inline";
import threadLight from "@/assets/connection-marks/thread-light.svg?url&no-inline";
import chainDark from "@/assets/connection-marks/chain-dark.svg?url&no-inline";
import chainLight from "@/assets/connection-marks/chain-light.svg?url&no-inline";
import plaitDark from "@/assets/connection-marks/plait-dark.svg?url&no-inline";
import plaitLight from "@/assets/connection-marks/plait-light.svg?url&no-inline";
import { useDocumentTheme, type DocumentTheme } from "@/lib/use-document-theme";
import { cn } from "@/lib/utils";

const MARK_ASSETS: Readonly<Record<ConnectionMark, Readonly<Record<DocumentTheme, string>>>> = {
  weave: { dark: weaveDark, light: weaveLight },
  bars: { dark: barsDark, light: barsLight },
  lattice: { dark: latticeDark, light: latticeLight },
  rings: { dark: ringsDark, light: ringsLight },
  ring: { dark: ringDark, light: ringLight },
  trefoil: { dark: trefoilDark, light: trefoilLight },
  bight: { dark: bightDark, light: bightLight },
  arcs: { dark: arcsDark, light: arcsLight },
  loop: { dark: loopDark, light: loopLight },
  clasp: { dark: claspDark, light: claspLight },
  penta: { dark: pentaDark, light: pentaLight },
  rope: { dark: ropeDark, light: ropeLight },
  nested: { dark: nestedDark, light: nestedLight },
  thread: { dark: threadDark, light: threadLight },
  chain: { dark: chainDark, light: chainLight },
  plait: { dark: plaitDark, light: plaitLight },
};

/** One of the marks that tell custom endpoints apart, drawn for the current appearance. */
export function ConnectionMarkIcon({
  mark,
  className,
}: {
  readonly mark: ConnectionMark;
  readonly className?: string | undefined;
}) {
  const theme = useDocumentTheme();
  return (
    <img
      src={MARK_ASSETS[mark][theme]}
      alt=""
      aria-hidden="true"
      draggable={false}
      data-connection-mark={mark}
      className={cn("size-4 shrink-0", className)}
    />
  );
}
