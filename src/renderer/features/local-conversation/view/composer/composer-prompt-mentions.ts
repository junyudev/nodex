import {
  humanizeComposerSkillName,
  inlineSkillMentionClassName,
} from "@/lib/skill-mention-presentation";
import { subscribeAppLocale } from "@/lib/i18n";
import { buildPageDeepLink, parsePageDeepLink } from "@/lib/page-deeplink";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import {
  DOMSerializer,
  type DOMOutputSpec,
  type Node as ProseMirrorNode,
  type NodeSpec,
} from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import { resolveSubagentAvatarAsset } from "../shared/subagent-avatar";

export type ComposerPromptMentionKind =
  | "agent"
  | "app"
  | "chatgpt-conversation"
  | "file"
  | "page"
  | "plugin"
  | "skill"
  | "site"
  | "thread";

export interface ComposerPromptMentionInput {
  readonly kind: ComposerPromptMentionKind;
  readonly name: string;
  readonly path: string;
  readonly conversationId?: string | null;
  readonly displayName?: string;
  readonly description?: string | null;
  readonly fsPath?: string | null;
  readonly iconUrl?: string | null;
  readonly iconUrlDark?: string | null;
  readonly brandColor?: string | null;
  readonly promptLinkLabel?: string | null;
}

export interface ComposerPromptMentionAttrs {
  readonly kind: ComposerPromptMentionKind;
  readonly name: string;
  readonly conversationId: string;
  readonly displayName: string;
  readonly path: string;
  readonly description: string;
  readonly fsPath: string;
  readonly iconUrl: string;
  readonly iconUrlDark: string;
  readonly brandColor: string;
  readonly promptLinkLabel: string;
}

export interface ComposerPromptMentionMetadataInventory {
  readonly apps: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly logoUrl: string | null;
    readonly logoUrlDark: string | null;
  }[];
  readonly plugins: readonly {
    readonly name: string;
    readonly displayName: string;
    readonly description: string | null;
    readonly path: string;
    readonly iconUrl: string | null;
    readonly iconUrlDark: string | null;
    readonly brandColor: string | null;
  }[];
  readonly skills: readonly {
    readonly name: string;
    readonly displayName: string;
    readonly description: string;
    readonly iconUrl: string | null;
    readonly brandColor: string | null;
    readonly path: string;
  }[];
}

function normalizeMentionIconUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  if (!normalized) return "";
  if (/^data:image\/(?:png|gif|jpeg|webp|svg\+xml);base64,/iu.test(normalized)) {
    return normalized;
  }
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" || url.protocol === "app:" ? url.toString() : "";
  } catch {
    return "";
  }
}

export function normalizeComposerAppMentionName(name: string): string {
  const normalized = name
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return normalized || "app";
}

export function normalizePromptMention(
  input: ComposerPromptMentionInput,
): ComposerPromptMentionAttrs {
  return {
    kind: input.kind,
    name: input.name.trim(),
    conversationId: input.conversationId?.trim() ?? "",
    displayName: input.displayName?.trim() || input.name.trim(),
    path: input.path.trim(),
    description: input.description?.trim() ?? "",
    fsPath: input.fsPath?.trim() || input.path.trim(),
    iconUrl: normalizeMentionIconUrl(input.iconUrl),
    iconUrlDark: normalizeMentionIconUrl(input.iconUrlDark),
    brandColor: /^#[\da-f]{3,8}$/iu.test(input.brandColor?.trim() ?? "")
      ? input.brandColor!.trim()
      : "",
    promptLinkLabel: input.kind === "skill" ? (input.promptLinkLabel?.trim() ?? "") : "",
  };
}

export function mentionLabel(attrs: ComposerPromptMentionAttrs): string {
  if (
    attrs.kind === "page" ||
    attrs.kind === "file" ||
    attrs.kind === "site" ||
    attrs.kind === "chatgpt-conversation"
  ) {
    return attrs.displayName;
  }
  if (attrs.kind === "skill" && attrs.promptLinkLabel) {
    return attrs.promptLinkLabel;
  }
  return `${attrs.kind === "app" || attrs.kind === "skill" ? "$" : "@"}${attrs.name}`;
}

export function mentionDisplayText(attrs: ComposerPromptMentionAttrs): string {
  return attrs.kind === "agent" || attrs.kind === "thread"
    ? `@${attrs.displayName}`
    : attrs.displayName;
}

function isLikelyComposerFileMentionPath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path.startsWith("./") ||
    path.startsWith("../") ||
    path.startsWith("~/") ||
    /^[a-z]:[\\/]/iu.test(path) ||
    path.includes("/") ||
    path.includes("\\")
  );
}

export function isUrlLikeComposerMentionPath(path: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(path) ||
    /^(?:mailto|tel):/iu.test(path) ||
    /^www\./iu.test(path)
  );
}

function parseComposerSkillPromptLabel(label: string): {
  readonly name: string;
  readonly displayName: string;
} {
  const queryIndex = label.indexOf("?");
  if (queryIndex < 0) {
    return {
      name: label,
      displayName: humanizeComposerSkillName(label),
    };
  }
  const name = label.slice(0, queryIndex).trim();
  const displayName = new URLSearchParams(label.slice(queryIndex + 1)).get("label")?.trim();
  return {
    name,
    displayName: displayName || humanizeComposerSkillName(name),
  };
}

/**
 * A mention is written as a link. An image, `![…](…)`, and brackets a backslash keeps as text
 * never are. Labels may escape brackets, as Page titles written by the Composer do.
 */
export const composerMentionLinkPattern = (): RegExp =>
  /(?<=(?<!\\)(?:\\\\)*)(?<!!)\[((?:\\.|[^\]\\\n])+)\]\(([^)\n]+)\)/gu;

export function parseComposerPromptMentionLink(
  rawLabel: string,
  rawPath: string,
): ComposerPromptMentionInput | null {
  const path = rawPath.trim();
  const label = rawLabel.trim();
  if (!path || !label) return null;
  const page = parsePageDeepLink(path);
  if (page) {
    const title = label.replace(/\\([\\[\]])/gu, "$1");
    return { kind: "page", name: title, displayName: title, path: buildPageDeepLink(page) };
  }
  const prefix = label.startsWith("@") ? "@" : label.startsWith("$") ? "$" : null;
  const unprefixedLabel = prefix ? label.slice(1).trim() : label;
  if (!unprefixedLabel) return null;

  const kind: ComposerPromptMentionKind | null = path.startsWith("plugin://")
    ? "plugin"
    : path.startsWith("app://")
      ? "app"
      : path.startsWith("thread://") ||
          path.startsWith("agent://") ||
          path.startsWith("subagent://")
        ? "agent"
        : path.startsWith("chatgpt-conversation://")
          ? "chatgpt-conversation"
          : path.startsWith("site://") || path.startsWith("sites-project://")
            ? "site"
            : prefix === "$" && !isUrlLikeComposerMentionPath(path)
              ? "skill"
              : !isUrlLikeComposerMentionPath(path) &&
                  (prefix === null || isLikelyComposerFileMentionPath(path))
                ? "file"
                : null;
  if (kind === null) return null;

  const skillLabel = kind === "skill" ? parseComposerSkillPromptLabel(unprefixedLabel) : null;
  return {
    kind,
    name:
      kind === "app"
        ? normalizeComposerAppMentionName(unprefixedLabel)
        : (skillLabel?.name ?? unprefixedLabel),
    displayName: skillLabel?.displayName ?? unprefixedLabel,
    path,
    ...(kind === "skill" ? { promptLinkLabel: label } : {}),
  };
}

export function serializeComposerPromptMentionLink(input: ComposerPromptMentionInput): string {
  const mention = normalizePromptMention(input);
  if (!mention.name || !mention.path) return "";
  const label =
    mention.kind === "page"
      ? mentionLabel(mention)
          .replace(/[\r\n]/gu, " ")
          .replace(/[\\[\]]/gu, "\\$&")
      : mentionLabel(mention);
  const page = mention.kind === "page" ? parsePageDeepLink(mention.path) : null;
  return `[${label}](${page ? buildPageDeepLink(page) : mention.path})`;
}

function parseMentionDom(element: HTMLElement): ComposerPromptMentionAttrs | false {
  const kind = element.dataset.mentionKind as ComposerPromptMentionKind | undefined;
  const name = element.dataset.mentionName?.trim() ?? "";
  const path = element.dataset.promptLinkHref?.trim() ?? "";
  if (!kind || !name || !path) return false;

  return normalizePromptMention({
    kind,
    name,
    displayName: element.dataset.mentionDisplayName,
    description: element.dataset.mentionDescription,
    conversationId: element.dataset.mentionConversationId,
    fsPath: element.dataset.mentionFsPath,
    path,
    iconUrl: element.dataset.mentionIcon,
    iconUrlDark: element.dataset.mentionIconDark,
    brandColor: element.dataset.mentionBrandColor,
    promptLinkLabel: element.dataset.promptLinkLabel,
  });
}

function readRequiredMentionDomAttribute(element: HTMLElement, name: string): string | null {
  const value = element.getAttribute(name)?.trim() ?? "";
  return value || null;
}

function parseFileMentionDom(element: HTMLElement): ComposerPromptMentionAttrs | false {
  const displayName = readRequiredMentionDomAttribute(element, "at-mention-label");
  const path = readRequiredMentionDomAttribute(element, "at-mention-path");
  const fsPath = readRequiredMentionDomAttribute(element, "at-mention-fs-path");
  if (!displayName || !path || !fsPath) return false;
  return normalizePromptMention({
    kind: "file",
    name: displayName,
    displayName,
    path,
    fsPath,
  });
}

function parseAgentMentionDom(element: HTMLElement): ComposerPromptMentionAttrs | false {
  const name = readRequiredMentionDomAttribute(element, "agent-mention-name");
  const path = readRequiredMentionDomAttribute(element, "agent-mention-path");
  if (!name || !path) return false;
  return normalizePromptMention({
    kind: "agent",
    name,
    displayName: element.getAttribute("agent-mention-display-name") ?? name,
    conversationId: element.getAttribute("agent-mention-conversation-id"),
    path,
  });
}

function parseCapabilityMentionDom(
  element: HTMLElement,
  kind: "app" | "plugin" | "skill",
): ComposerPromptMentionAttrs | false {
  const namespace = `${kind}-mention`;
  const name = readRequiredMentionDomAttribute(element, `${namespace}-name`);
  const path = readRequiredMentionDomAttribute(element, `${namespace}-path`);
  if (!name || !path) return false;
  return normalizePromptMention({
    kind,
    name,
    displayName: element.getAttribute(`${namespace}-display-name`) ?? name,
    path,
    iconUrl: element.getAttribute(`${namespace}-icon`),
    brandColor: element.getAttribute(`${namespace}-brand-color`),
    promptLinkLabel: element.dataset.promptLinkLabel,
  });
}

function parseChatGptConversationMentionDom(
  element: HTMLElement,
): ComposerPromptMentionAttrs | false {
  const conversationId = readRequiredMentionDomAttribute(
    element,
    "chatgpt-conversation-mention-conversation-id",
  );
  const path = readRequiredMentionDomAttribute(element, "chatgpt-conversation-mention-path");
  const title = readRequiredMentionDomAttribute(element, "chatgpt-conversation-mention-title");
  if (!conversationId || !path || !title) return false;
  return normalizePromptMention({
    kind: "chatgpt-conversation",
    name: title,
    displayName: title,
    conversationId,
    path,
  });
}

function parseSitesProjectMentionDom(element: HTMLElement): ComposerPromptMentionAttrs | false {
  const path = readRequiredMentionDomAttribute(element, "sites-project-mention-path");
  const title = readRequiredMentionDomAttribute(element, "sites-project-mention-title");
  if (!path || !title) return false;
  return normalizePromptMention({
    kind: "site",
    name: title,
    displayName: title,
    path,
  });
}

/** Identity is rebuilt from the persisted target; asset URLs never enter the draft. */
function buildSubagentMentionIcon(attrs: ComposerPromptMentionAttrs): DOMOutputSpec | null {
  if (attrs.kind !== "agent") return null;
  const pathThreadId = /^(?:agent|subagent):\/\/(.+)$/u.exec(attrs.path)?.[1];
  const threadId = attrs.conversationId || pathThreadId;
  if (!threadId) return null;
  const asset = resolveSubagentAvatarAsset(threadId);
  return [
    "span",
    {
      "aria-hidden": "true",
      "data-subagent-avatar-seed": threadId,
      class: "relative h-[1lh] w-3.5 shrink-0",
    },
    [
      "img",
      {
        src: asset.light,
        alt: "",
        draggable: "false",
        class: "absolute top-1/2 size-3.5 -translate-y-1/2 [html[data-theme=dark]_&]:hidden",
      },
    ],
    [
      "img",
      {
        src: asset.dark,
        alt: "",
        draggable: "false",
        class: "absolute top-1/2 hidden size-3.5 -translate-y-1/2 [html[data-theme=dark]_&]:block",
      },
    ],
  ];
}

function buildMentionDom(node: ProseMirrorNode): DOMOutputSpec {
  const attrs = node.attrs as ComposerPromptMentionAttrs;
  const label = mentionLabel(attrs);
  const domAttrs: Record<string, string> = {
    "data-composer-mention": "true",
    "data-mention-kind": attrs.kind,
    "data-mention-name": attrs.name,
    "data-mention-conversation-id": attrs.conversationId,
    "data-mention-display-name": attrs.displayName,
    "data-mention-description": attrs.description,
    "data-mention-fs-path": attrs.fsPath,
    "data-mention-icon": attrs.iconUrl,
    "data-mention-icon-dark": attrs.iconUrlDark,
    "data-mention-brand-color": attrs.brandColor,
    "data-prompt-link-href": attrs.path,
    "data-prompt-link-label": label,
    contenteditable: "false",
    class: inlineSkillMentionClassName,
  };
  if (attrs.kind === "skill") {
    domAttrs.role = "link";
    domAttrs.tabindex = "0";
  }
  if (attrs.brandColor) {
    domAttrs.style = [
      `--inline-mention-base-color:${attrs.brandColor}`,
      `--inline-mention-dark-base-color:color-mix(in oklch, ${attrs.brandColor} 50%, var(--color-token-foreground) 50%)`,
    ].join(";");
  }
  if (attrs.kind === "file") {
    domAttrs["at-mention-label"] = attrs.displayName;
    domAttrs["at-mention-path"] = attrs.path;
    domAttrs["at-mention-fs-path"] = attrs.fsPath;
  } else if (attrs.kind === "site") {
    domAttrs["sites-project-mention-path"] = attrs.path;
    domAttrs["sites-project-mention-title"] = attrs.displayName;
  } else if (attrs.kind === "chatgpt-conversation") {
    domAttrs["chatgpt-conversation-mention-conversation-id"] = attrs.path.slice(
      "chatgpt-conversation://".length,
    );
    domAttrs["chatgpt-conversation-mention-path"] = attrs.path;
    domAttrs["chatgpt-conversation-mention-title"] = attrs.displayName;
  } else {
    const namespacedPrefix = attrs.kind === "thread" ? "agent-mention" : `${attrs.kind}-mention`;
    domAttrs[`${namespacedPrefix}-name`] = attrs.name;
    domAttrs[`${namespacedPrefix}-display-name`] = attrs.displayName;
    domAttrs[`${namespacedPrefix}-path`] = attrs.path;
    domAttrs[`${namespacedPrefix}-icon`] = attrs.iconUrl;
    domAttrs[`${namespacedPrefix}-brand-color`] = attrs.brandColor;
    if (namespacedPrefix === "agent-mention" && attrs.conversationId) {
      domAttrs["agent-mention-conversation-id"] = attrs.conversationId;
    }
  }

  const icon: DOMOutputSpec =
    buildSubagentMentionIcon(attrs) ??
    (attrs.iconUrl
      ? attrs.iconUrlDark && attrs.iconUrlDark !== attrs.iconUrl
        ? [
            "span",
            {
              "aria-hidden": "true",
              class: "relative h-[1lh] w-4 shrink-0",
            },
            [
              "img",
              {
                src: attrs.iconUrlDark,
                alt: "",
                draggable: "false",
                referrerpolicy: "no-referrer",
                class:
                  "icon-xs absolute top-1/2 hidden -translate-y-1/2 rounded-2xs object-contain dark:block",
              },
            ],
            [
              "img",
              {
                src: attrs.iconUrl,
                alt: "",
                draggable: "false",
                referrerpolicy: "no-referrer",
                class:
                  "icon-xs absolute top-1/2 -translate-y-1/2 rounded-2xs object-contain dark:hidden",
              },
            ],
          ]
        : [
            "span",
            {
              "aria-hidden": "true",
              class: "relative h-[1lh] w-4 shrink-0",
            },
            [
              "img",
              {
                src: attrs.iconUrl,
                alt: "",
                draggable: "false",
                referrerpolicy: "no-referrer",
                class: "icon-xs absolute top-1/2 -translate-y-1/2 rounded-2xs object-contain",
              },
            ],
          ]
      : [
          "span",
          {
            "aria-hidden": "true",
            class: "relative h-[1lh] w-4 shrink-0 text-center text-[10px] leading-[1lh]",
          },
          "",
        ]);

  return [
    "span",
    domAttrs,
    icon,
    ["span", { class: "min-w-0 break-words" }, mentionDisplayText(attrs)],
  ];
}

export function createMentionNodeView(node: ProseMirrorNode, view: EditorView): NodeView {
  const { dom } = DOMSerializer.renderSpec(view.dom.ownerDocument, buildMentionDom(node));
  const attrs = node.attrs as ComposerPromptMentionAttrs;
  if (attrs.kind !== "thread" && !(attrs.kind === "agent" && attrs.path.startsWith("thread://"))) {
    return { dom };
  }
  const label = dom instanceof HTMLElement ? dom.lastElementChild : null;
  if (!label) return { dom };

  // The node and its clipboard serialization retain the original mention attributes.
  const updateTitle = () => {
    const title = `@${presentSessionTitle(attrs.displayName)}`;
    if (label.textContent !== title) label.textContent = title;
  };
  updateTitle();
  return {
    dom,
    destroy: subscribeAppLocale(updateTitle),
    ignoreMutation: (mutation) => mutation.type !== "selection",
  };
}

/** A mention stands in a message as one character that is chosen, moved and deleted whole. */
export const promptMentionNode: NodeSpec = {
  inline: true,
  group: "inline",
  atom: true,
  draggable: false,
  selectable: false,
  leafText: (node) => mentionLabel(node.attrs as ComposerPromptMentionAttrs),
  attrs: {
    kind: { default: "file" },
    name: { default: "" },
    conversationId: { default: "" },
    displayName: { default: "" },
    path: { default: "" },
    description: { default: "" },
    fsPath: { default: "" },
    iconUrl: { default: "" },
    iconUrlDark: { default: "" },
    brandColor: { default: "" },
    promptLinkLabel: { default: "" },
  },
  parseDOM: [
    {
      tag: "span[data-composer-mention='true']",
      getAttrs: (node) => (node instanceof HTMLElement ? parseMentionDom(node) : false),
    },
    {
      tag: "span[at-mention-label][at-mention-path][at-mention-fs-path]",
      getAttrs: (node) => (node instanceof HTMLElement ? parseFileMentionDom(node) : false),
    },
    {
      tag: "span[agent-mention-name][agent-mention-path]",
      getAttrs: (node) => (node instanceof HTMLElement ? parseAgentMentionDom(node) : false),
    },
    ...(["app", "plugin", "skill"] as const).map((kind) => ({
      tag: `span[${kind}-mention-name][${kind}-mention-path]`,
      getAttrs: (node: HTMLElement) =>
        node instanceof HTMLElement ? parseCapabilityMentionDom(node, kind) : false,
    })),
    {
      tag: "span[chatgpt-conversation-mention-conversation-id][chatgpt-conversation-mention-path][chatgpt-conversation-mention-title]",
      getAttrs: (node) =>
        node instanceof HTMLElement ? parseChatGptConversationMentionDom(node) : false,
    },
    {
      tag: "span[sites-project-mention-path][sites-project-mention-title]",
      getAttrs: (node) => (node instanceof HTMLElement ? parseSitesProjectMentionDom(node) : false),
    },
  ],
  toDOM: buildMentionDom,
};

/** A document with its mentions named and drawn as the apps, plugins and skills known now. */
export function projectPromptMentionMetadata(
  document: ProseMirrorNode,
  inventory: ComposerPromptMentionMetadataInventory,
): ProseMirrorNode {
  const skillsByPath = new Map(inventory.skills.map((skill) => [skill.path, skill] as const));
  const skillsByName = new Map(
    inventory.skills.map((skill) => [skill.name.toLocaleLowerCase(), skill] as const),
  );
  const appsByPath = new Map<string, ComposerPromptMentionMetadataInventory["apps"][number]>(
    inventory.apps.map((app) => [`app://${app.id}`, app] as const),
  );
  const appsByName = new Map(
    inventory.apps.flatMap((app) => [
      [app.id.toLocaleLowerCase(), app] as const,
      [normalizeComposerAppMentionName(app.name), app] as const,
    ]),
  );
  const pluginsByPath = new Map(inventory.plugins.map((plugin) => [plugin.path, plugin] as const));
  const pluginsByName = new Map(
    inventory.plugins.flatMap((plugin) => [
      [plugin.name.toLocaleLowerCase(), plugin] as const,
      [plugin.displayName.toLocaleLowerCase(), plugin] as const,
    ]),
  );
  let transaction = EditorState.create({ doc: document }).tr;
  let changed = false;

  document.descendants((node, position) => {
    if (node.type.name !== "mention") return true;
    const attrs = node.attrs as ComposerPromptMentionAttrs;
    let next: ComposerPromptMentionAttrs | null = null;

    if (attrs.kind === "skill") {
      const skill =
        skillsByPath.get(attrs.path) ?? skillsByName.get(attrs.name.toLocaleLowerCase());
      if (skill) {
        next = normalizePromptMention({
          ...attrs,
          kind: "skill",
          name: skill.name,
          displayName: skill.displayName,
          description: skill.description,
          iconUrl: skill.iconUrl,
          brandColor: skill.brandColor,
          path: skill.path,
        });
      }
    } else if (attrs.kind === "app") {
      const app = appsByPath.get(attrs.path) ?? appsByName.get(attrs.name.toLocaleLowerCase());
      if (app) {
        next = normalizePromptMention({
          ...attrs,
          kind: "app",
          name: normalizeComposerAppMentionName(app.name),
          displayName: app.name,
          description: app.description,
          path: `app://${app.id}`,
          iconUrl: app.logoUrl,
          iconUrlDark: app.logoUrlDark,
        });
      }
    } else if (attrs.kind === "plugin") {
      const plugin =
        pluginsByPath.get(attrs.path) ?? pluginsByName.get(attrs.name.toLocaleLowerCase());
      if (plugin) {
        next = normalizePromptMention({
          ...attrs,
          kind: "plugin",
          name: plugin.name,
          displayName: plugin.displayName,
          description: plugin.description,
          path: plugin.path,
          iconUrl: plugin.iconUrl,
          iconUrlDark: plugin.iconUrlDark,
          brandColor: plugin.brandColor,
        });
      }
    }

    if (!next) return true;
    const metadataChanged = (Object.keys(next) as (keyof ComposerPromptMentionAttrs)[]).some(
      (key) => next[key] !== attrs[key],
    );
    if (!metadataChanged) return true;

    changed = true;
    transaction = transaction.setNodeMarkup(position, undefined, next);
    return true;
  });

  return changed ? transaction.doc : document;
}
