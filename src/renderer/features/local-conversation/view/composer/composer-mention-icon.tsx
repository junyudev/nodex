import type { SVGProps } from "react";
import {
  ComposerCapabilityIcon,
  normalizeSafeIconUrl,
} from "@/components/shared/skill-mention-icon";
import { cn } from "@/lib/utils";
import {
  CHAT_BUBBLE_PATH,
  FOLDER_PATH,
  GLOBE_OUTLINE_PATH,
  PLUGINS_OUTLINE_PATH,
  SITES_PROJECT_PATHS,
  SPARKLES_PATHS,
  TEXT_PAGE_PATHS,
} from "../../../../../shared/icon-geometry";
import { resolveSubagentAvatarAsset, SubagentAvatar } from "../shared/subagent-avatar";
import type { ComposerPromptMentionInput } from "./composer-prompt-mentions";

/*
 * A mention shows its own picture, or else the icon of its kind, and it shows the same one where
 * it is chosen and in the message. The menu is React and the message is an editor document, so
 * each draws from the description here.
 */

type MentionIdentity = Pick<
  ComposerPromptMentionInput,
  "kind" | "path" | "conversationId" | "iconUrl" | "iconUrlDark"
>;

interface MentionGlyph {
  readonly grid: number;
  readonly className: string;
  readonly shapes: readonly (Pick<
    SVGProps<SVGPathElement>,
    "fill" | "stroke" | "strokeWidth" | "fillRule" | "clipRule"
  > & { readonly d: string })[];
}

const filled = (shapes: MentionGlyph["shapes"]): MentionGlyph["shapes"] =>
  shapes.map((shape) => ({ fill: "currentColor", ...shape }));

const PAGE_GLYPH: MentionGlyph = {
  grid: 20,
  className: "size-4",
  shapes: filled(TEXT_PAGE_PATHS),
};
const FOLDER_GLYPH: MentionGlyph = {
  grid: 16,
  className: "size-4",
  shapes: filled([{ d: FOLDER_PATH, fillRule: "evenodd", clipRule: "evenodd" }]),
};
const CHAT_GLYPH: MentionGlyph = {
  grid: 16,
  className: "size-4",
  shapes: filled([{ d: CHAT_BUBBLE_PATH }]),
};
const SITE_GLYPH: MentionGlyph = { grid: 24, className: "size-4", shapes: SITES_PROJECT_PATHS };
// These reach the edges of their grid, so they take less room to look the same size.
const SKILL_GLYPH: MentionGlyph = {
  grid: 16,
  className: "size-3.5",
  shapes: filled(SPARKLES_PATHS),
};
const PLUGIN_GLYPH: MentionGlyph = {
  grid: 20,
  className: "size-3.5",
  shapes: [{ d: PLUGINS_OUTLINE_PATH, stroke: "currentColor", strokeWidth: 1.2 }],
};
const BROWSER_GLYPH: MentionGlyph = {
  grid: 20,
  className: "size-3.5",
  shapes: filled([{ d: GLOBE_OUTLINE_PATH, fillRule: "evenodd", clipRule: "evenodd" }]),
};

function mentionGlyph({ kind, path }: MentionIdentity): MentionGlyph {
  switch (kind) {
    case "page":
      return PAGE_GLYPH;
    case "file":
      return /[\\/]$/u.test(path) ? FOLDER_GLYPH : PAGE_GLYPH;
    case "agent":
    case "thread":
    case "chatgpt-conversation":
      return CHAT_GLYPH;
    case "site":
      return SITE_GLYPH;
    case "skill":
      return SKILL_GLYPH;
    case "app":
      return PLUGIN_GLYPH;
    case "plugin":
      return path.startsWith("plugin://browser@") ? BROWSER_GLYPH : PLUGIN_GLYPH;
  }
}

/** The thread whose avatar stands for a subagent, read from the target the draft keeps. */
function subagentSeed({ kind, path, conversationId }: MentionIdentity): string | null {
  if (kind !== "agent") return null;
  return conversationId || (/^(?:agent|subagent):\/\/(.+)$/u.exec(path)?.[1] ?? null);
}

/** A mention's icon in a menu. */
export function ComposerMentionIcon({ mention }: { readonly mention: ComposerPromptMentionInput }) {
  const seed = subagentSeed(mention);
  if (seed) {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center">
        <SubagentAvatar seed={seed} />
      </span>
    );
  }
  const glyph = mentionGlyph(mention);
  return (
    <ComposerCapabilityIcon
      iconUrl={mention.iconUrl ?? null}
      iconUrlDark={mention.iconUrlDark ?? null}
      brandColor={mention.brandColor ?? null}
      fallback={
        <svg viewBox={`0 0 ${glyph.grid} ${glyph.grid}`} fill="none" className={glyph.className}>
          {glyph.shapes.map((shape) => (
            <path key={shape.d} {...shape} />
          ))}
        </svg>
      }
    />
  );
}

const SVG = "http://www.w3.org/2000/svg";

function createGlyph({ grid, className, shapes }: MentionGlyph, theme = ""): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${grid} ${grid}`);
  svg.setAttribute("fill", "none");
  svg.setAttribute("class", cn(className, theme));
  for (const shape of shapes) {
    const path = document.createElementNS(SVG, "path");
    for (const [name, value] of Object.entries(shape))
      path.setAttribute(
        name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`),
        String(value),
      );
    svg.append(path);
  }
  return svg;
}

/** A mention's icon in the message, on the line of its name and in its color. */
export function createComposerMentionIcon(mention: MentionIdentity): HTMLElement {
  const slot = document.createElement("span");
  slot.setAttribute("aria-hidden", "true");
  slot.className = "flex h-[1lh] w-4 shrink-0 items-center justify-center";

  const seed = subagentSeed(mention);
  if (seed) slot.dataset.subagentAvatarSeed = seed;
  const light = seed
    ? resolveSubagentAvatarAsset(seed).light
    : normalizeSafeIconUrl(mention.iconUrl ?? null);
  if (!light) {
    slot.append(createGlyph(mentionGlyph(mention)));
    return slot;
  }
  const dark = seed
    ? resolveSubagentAvatarAsset(seed).dark
    : (normalizeSafeIconUrl(mention.iconUrlDark ?? null) ?? light);
  const show = (source: string, theme: string) => {
    const image = document.createElement("img");
    image.src = source;
    image.alt = "";
    image.draggable = false;
    image.referrerPolicy = "no-referrer";
    image.className = cn(seed ? "size-3.5" : "size-4 rounded-2xs", "object-contain", theme);
    // An icon that cannot be fetched, such as offline, leaves the kind's own.
    image.addEventListener("error", () =>
      image.replaceWith(createGlyph(mentionGlyph(mention), theme)),
    );
    slot.append(image);
  };
  if (dark === light) show(light, "");
  else {
    show(light, "[html[data-theme=dark]_&]:hidden");
    show(dark, "hidden [html[data-theme=dark]_&]:block");
  }
  return slot;
}
