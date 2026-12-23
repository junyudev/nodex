import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tailwind-merge knows Tailwind's own names. A theme size it has not been told about reads as a
 * color, so the text color beside it would remove it: every `--text-*` size belongs here.
 */
const mergeClasses = extendTailwindMerge<"icon-size" | "role-font-size">({
  extend: {
    classGroups: {
      // These sizes set no line height, so unlike `text-sm` they keep a `leading-*` before them.
      "role-font-size": [
        {
          text: [
            "size-chat",
            "size-chat-sm",
            "size-code",
            "size-code-sm",
            "heading-sm",
            "heading-md",
            "heading-lg",
            "heading-app",
            "document",
            "dynamic-isle-row",
          ],
        },
      ],
      "icon-size": [
        "icon-3xs",
        "icon-xxs",
        "icon-2xs",
        "icon-xs",
        "icon-sm",
        "icon-base",
        "icon-md",
        "icon-lg",
      ],
    },
    conflictingClassGroups: {
      "icon-size": ["size", "w", "h"],
      size: ["icon-size"],
      "role-font-size": ["font-size"],
      "font-size": ["role-font-size"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return mergeClasses(clsx(inputs));
}

/**
 * The record without `key`, or the same record when it has no such key, so state updaters keep
 * their identity when nothing changes. A plain helper keeps the computed-key destructuring out of
 * compiled components and hooks.
 */
export function omitRecordKey<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Readonly<Record<string, Value>> {
  if (!Object.hasOwn(record, key)) return record;
  const { [key]: _omitted, ...rest } = record;
  return rest;
}
