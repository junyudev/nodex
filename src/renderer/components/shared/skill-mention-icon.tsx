import { useState, type ReactNode } from "react";
import { Sparkles } from "./icons/generic-icons";
import { useDocumentTheme } from "@/lib/use-document-theme";

function isSafeBrandColor(value: string | null): value is string {
  return Boolean(value && /^#[\da-f]{3,8}$/iu.test(value));
}

export function normalizeSafeIconUrl(value: string | null): string | null {
  const normalized = value?.trim() ?? "";
  if (!normalized) return null;
  if (/^data:image\/(?:png|gif|jpeg|webp|svg\+xml);base64,/iu.test(normalized)) {
    return normalized;
  }
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" || url.protocol === "app:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A capability's own icon, or `fallback` when it has none or its icon cannot be fetched. */
export function ComposerCapabilityIcon({
  iconUrl,
  iconUrlDark,
  brandColor,
  fallback,
}: {
  readonly iconUrl: string | null;
  readonly iconUrlDark: string | null;
  readonly brandColor: string | null;
  readonly fallback: ReactNode;
}) {
  const theme = useDocumentTheme();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const lightUrl = normalizeSafeIconUrl(iconUrl);
  const url =
    lightUrl && theme === "dark" ? (normalizeSafeIconUrl(iconUrlDark) ?? lightUrl) : lightUrl;
  const safeBrandColor = isSafeBrandColor(brandColor) ? brandColor : undefined;

  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center"
      style={safeBrandColor ? { color: safeBrandColor } : undefined}
    >
      {url && url !== failedUrl ? (
        <img
          src={url}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-4 rounded-2xs object-contain"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        fallback
      )}
    </span>
  );
}

export function SkillMentionIcon({
  iconUrl = null,
  brandColor = null,
}: {
  readonly iconUrl?: string | null;
  readonly brandColor?: string | null;
}) {
  return (
    <ComposerCapabilityIcon
      iconUrl={iconUrl}
      iconUrlDark={null}
      brandColor={brandColor}
      fallback={<Sparkles className="size-3.5" />}
    />
  );
}
