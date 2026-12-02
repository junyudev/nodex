import type { PluginAppPresentation } from "../../../../shared/agent-plugins/app-binding";
import { useState, type ReactNode } from "react";
import { PluginsIcon } from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import type { PluginRow } from "../plugin-management";

export interface PluginLogoSource {
  readonly logoUrl: string | null;
  readonly logoDarkUrl: string | null;
  readonly name: string;
}

export function pluginLogoSource(row: PluginRow): PluginLogoSource {
  return {
    logoUrl: row.logoUrl ?? row.logoDarkUrl ?? row.composerIconUrl,
    logoDarkUrl: row.logoDarkUrl,
    name: row.summary.interface?.displayName ?? row.summary.name,
  };
}

/**
 * A plugin's logo, swapping to its dark artwork in dark appearance. A missing or broken
 * image falls back to the plugin glyph.
 */
export function PluginLogoImage({
  source,
  className,
  fallback,
}: {
  readonly source: PluginLogoSource;
  readonly className?: string;
  /** Shown instead of the plugin glyph when there is no usable image. */
  readonly fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const light = source.logoUrl;
  const dark = source.logoDarkUrl && source.logoDarkUrl !== light ? source.logoDarkUrl : null;
  if (!light || failed === light) {
    return fallback ?? <PluginsIcon aria-hidden className={cn("text-secondary", className)} />;
  }
  return (
    <>
      {dark ? (
        <img
          src={dark}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className={cn("hidden object-contain dark:block", className)}
        />
      ) : null}
      <img
        src={light}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        className={cn("object-contain", dark && "dark:hidden", className)}
        onError={() => setFailed(light)}
      />
    </>
  );
}

/** The 36px bordered tile that frames a plugin logo in directory rows. */
export function PluginLogoTile({
  source,
  className,
}: {
  readonly source: PluginLogoSource;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-default bg-surface",
        className,
      )}
    >
      <PluginLogoImage source={source} className="h-full w-full rounded-2xs" />
    </span>
  );
}

/** Paints a Mod's single-color navigation artwork with the surrounding text color. */
export function PluginAppGlyph({
  url,
  className,
}: {
  readonly url: string;
  readonly className: string;
}) {
  return (
    <span
      aria-hidden
      className={cn("shrink-0 bg-current mask-contain mask-center mask-no-repeat", className)}
      style={{ maskImage: `url(${JSON.stringify(url)})` }}
    />
  );
}

export function PluginAppLogo({
  presentation,
  className,
  composer = false,
}: {
  readonly presentation?: PluginAppPresentation;
  readonly className?: string;
  readonly composer?: boolean;
}) {
  const logoUrl = presentation?.logoUrl ?? presentation?.logoDarkUrl ?? null;
  const source = {
    logoUrl,
    logoDarkUrl: presentation?.logoDarkUrl ?? null,
    name: presentation?.pluginName ?? "",
  };
  const logo = <PluginLogoImage source={source} className={className} />;
  return composer && presentation?.composerIconUrl ? (
    <PluginLogoImage
      source={{ ...source, logoUrl: presentation.composerIconUrl, logoDarkUrl: null }}
      className={className}
      fallback={logo}
    />
  ) : (
    logo
  );
}
