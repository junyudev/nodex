import { z } from "zod";

/**
 * A Mod's strings in other display languages. Window restore decodes them with each Mod view's
 * presentation before the first window opens, so they live apart from the rest of the manifest.
 */
export const modContributionId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/u, "Use lowercase letters, digits and hyphens.");
export const modTitle = z.string().trim().min(1).max(80);

export const modDescription = z.string().trim().min(1);
export const modLanguageTag = z
  .string()
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u, "Use a language tag such as zh-CN.");

/** Contributions whose titles can be translated, by id. */
export const MOD_LOCALIZED_KINDS = ["views", "commands", "themes", "systemPrompts"] as const;
export type ModContributionKind = (typeof MOD_LOCALIZED_KINDS)[number];

const modLocalization = z.strictObject({
  displayName: modTitle.optional(),
  description: modDescription.optional(),
  views: z.record(modContributionId, modTitle).optional(),
  commands: z.record(modContributionId, modTitle).optional(),
  themes: z.record(modContributionId, modTitle).optional(),
  systemPrompts: z.record(modContributionId, modTitle).optional(),
});

export const modLocalizations = z.record(modLanguageTag, modLocalization);

export type ModLocalization = z.infer<typeof modLocalization>;
export type ModLocalizations = z.infer<typeof modLocalizations>;
