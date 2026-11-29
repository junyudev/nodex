import { useEffect, useState } from "react";
import { SkillPage } from "@/features/skills/view/skill-page";
import type { SkillInventoryEntry } from "../../../../shared/skill-inventory";
import type { CustomizeItemHost } from "../customize-navigation";
import { skillTryPrompt } from "../model/skill-model";
import type { PluginContext } from "../plugin-management";

/** The draft that tries a skill in a new chat. */
export function skillEntryTryPrompt(skill: SkillInventoryEntry): string {
  return skillTryPrompt({ name: skill.name, path: skill.manifestPath });
}

/** Skills created here whose page has yet to open, so it opens with the name ready to type. */
const createdSkills = new Set<string>();

export function markSkillCreated(skillId: string): void {
  createdSkills.add(skillId);
}

/** A skill as a Customize item: its page, in the tab it was opened in. */
export function SkillItemPage({
  context,
  skillId,
  host,
}: {
  readonly context: PluginContext;
  readonly skillId: string;
  readonly host: CustomizeItemHost;
}) {
  // Forget the mark once the page is on screen, so a render that never commits keeps it.
  const [created] = useState(() => createdSkills.has(skillId));
  useEffect(() => {
    createdSkills.delete(skillId);
  }, [skillId]);
  const { onTitleChange } = host;
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (name) onTitleChange(name);
  }, [name, onTitleChange]);
  return (
    <SkillPage
      key={skillId}
      context={context}
      skillId={skillId}
      autoFocusName={created}
      surfaceKey={host.surfaceKey}
      onMetadataChange={(skill) => setName(skill.name)}
      onOpenSkill={(next) => host.onRetarget({ kind: "skill", skillId: next, manifestPath: null })}
      onClose={host.onClose}
      onTry={(skill) => host.navigation.onStartChat(skillEntryTryPrompt(skill))}
    />
  );
}
