import {
  createMentionGlyph,
  MENTION_GLYPHS,
  MentionGlyphIcon,
  type MentionGlyph,
} from "@/components/shared/icons/mention-glyphs";
import {
  ComposerCapabilityIcon,
  normalizeSafeIconUrl,
} from "@/components/shared/skill-mention-icon";
import { cn } from "@/lib/utils";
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

function mentionGlyph({ kind, path }: MentionIdentity): MentionGlyph {
  switch (kind) {
    case "page":
      return MENTION_GLYPHS.page;
    case "file":
      return /[\\/]$/u.test(path) ? MENTION_GLYPHS.folder : MENTION_GLYPHS.page;
    case "agent":
    case "thread":
    case "chatgpt-conversation":
      return MENTION_GLYPHS.chat;
    case "site":
      return MENTION_GLYPHS.site;
    case "skill":
      return MENTION_GLYPHS.skill;
    case "app":
      return MENTION_GLYPHS.plugin;
    case "plugin":
      return path.startsWith("plugin://browser@") ? MENTION_GLYPHS.browser : MENTION_GLYPHS.plugin;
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
  return (
    <ComposerCapabilityIcon
      iconUrl={mention.iconUrl ?? null}
      iconUrlDark={mention.iconUrlDark ?? null}
      brandColor={mention.brandColor ?? null}
      fallback={<MentionGlyphIcon glyph={mentionGlyph(mention)} />}
    />
  );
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
    slot.append(createMentionGlyph(mentionGlyph(mention)));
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
      image.replaceWith(createMentionGlyph(mentionGlyph(mention), theme)),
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
