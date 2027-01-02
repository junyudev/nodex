import { getIntl } from "@/lib/i18n";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  agentRuntimeSettingsQueryOptions,
  readAgentRuntimeSettings,
  updateAgentRuntimeSettings,
} from "@/lib/agent-runtime-settings";
import { toastFailure } from "@/lib/failure-toast";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  type AgentInstruction,
} from "../../../shared/agent-instructions-settings";
import type { AgentRuntimeSettings } from "../../../shared/agent-runtime-settings";
import {
  isSystemPromptBlank,
  newSystemPrompt,
  type SavedSystemPrompt,
} from "../../../shared/system-prompts";
import { createUuidV7 } from "../../../shared/uuid-v7";
import {
  createInstructionSaveQueue,
  type AgentGuidance,
  type InstructionSaveQueue,
} from "./instruction-save-queue";

const settingsKey = agentRuntimeSettingsQueryOptions().queryKey;

/** One save queue per Query client, shared by every page that edits what Agents are told. */
const queues = new WeakMap<QueryClient, InstructionSaveQueue>();

const guidanceOf = ({
  instructions,
  systemPrompts,
  projectSystemPrompts,
}: AgentRuntimeSettings): AgentGuidance => ({ instructions, systemPrompts, projectSystemPrompts });

function saveQueue(client: QueryClient): InstructionSaveQueue {
  let queue = queues.get(client);
  if (queue) return queue;
  queue = createInstructionSaveQueue({
    current: () => {
      const settings = client.getQueryData(settingsKey);
      return settings && guidanceOf(settings);
    },
    show: (guidance) =>
      client.setQueryData(settingsKey, (settings) => settings && { ...settings, ...guidance }),
    read: async () => guidanceOf(await readAgentRuntimeSettings()),
    write: async (guidance) => guidanceOf(await updateAgentRuntimeSettings(client, guidance)),
    fail: (cause) =>
      toastFailure(
        getIntl().formatMessage({
          id: "instructions.saveFailed",
          defaultMessage: "Couldn’t save your instructions",
        }),
        cause,
        { id: "instructions-save-failed" },
      ),
  });
  queues.set(client, queue);
  return queue;
}

/** Waits for what the person just wrote to reach Main, which reads it for the chats it starts. */
export const agentGuidanceSaved = (client: QueryClient): Promise<void> =>
  queues.get(client)?.settled() ?? Promise.resolve();

/** A list the person keeps in order, and every edit to it, saved as soon as it is made. */
export interface GuidanceList<Item extends { readonly id: string }> {
  readonly items: readonly Item[];
  readonly ready: boolean;
  /** Replaces one item with what `update` makes of it. */
  readonly update: (id: string, update: (item: Item) => Item) => Promise<boolean>;
  readonly add: (item: Item) => Promise<boolean>;
  /** Puts an item back where it was, as when its deletion is undone. */
  readonly restore: (item: Item, index: number) => Promise<boolean>;
  readonly remove: (id: string) => Promise<boolean>;
  /** Places a copy right after the original and returns the copy's id. */
  readonly duplicate: (id: string) => string | null;
  /** Moves an item one place earlier or later. */
  readonly move: (id: string, step: -1 | 1) => Promise<boolean>;
}

/** Edits one of the lists; an edit whose item is gone by the time it is saved changes nothing. */
function guidanceList<Item extends { readonly id: string }>(
  items: readonly Item[],
  ready: boolean,
  edit: (change: (list: readonly Item[]) => readonly Item[]) => Promise<boolean>,
): GuidanceList<Item> {
  const editAt = (id: string, change: (list: readonly Item[], index: number) => readonly Item[]) =>
    edit((list) => {
      const index = list.findIndex((item) => item.id === id);
      return index < 0 ? list : change(list, index);
    });
  return {
    items,
    ready,
    update: (id, update) => editAt(id, (list, index) => list.with(index, update(list[index]!))),
    add: (item) => edit((list) => [...list, item]),
    restore: (item, index) => edit((list) => list.toSpliced(index, 0, item)),
    remove: (id) => editAt(id, (list, index) => list.toSpliced(index, 1)),
    duplicate: (id) => {
      const original = items.find((item) => item.id === id);
      if (!original) return null;
      const copy = { ...original, id: createUuidV7() };
      void editAt(id, (list, index) => list.toSpliced(index + 1, 0, copy));
      return copy.id;
    },
    move: (id, step) =>
      editAt(id, (list, index) => {
        const target = list[index + step];
        return target ? list.with(index, target).with(index + step, list[index]!) : list;
      }),
  };
}

/** The person's instructions, in the order Agents read them. */
export function useAgentInstructions(): GuidanceList<AgentInstruction> {
  const client = useQueryClient();
  const { data } = useQuery(agentRuntimeSettingsQueryOptions());
  const { instructions } = data?.instructions ?? DEFAULT_AGENT_INSTRUCTIONS_SETTINGS;
  return guidanceList(instructions, data !== undefined, (change) =>
    saveQueue(client).apply((current) => {
      const list = current.instructions.instructions;
      const next = change(list);
      return next === list ? current : { ...current, instructions: { instructions: [...next] } };
    }),
  );
}

const NO_SYSTEM_PROMPTS: readonly SavedSystemPrompt[] = [];

/** The system prompts the person can start a chat with. */
export function useSystemPrompts(): GuidanceList<SavedSystemPrompt> {
  const client = useQueryClient();
  const { data } = useQuery(agentRuntimeSettingsQueryOptions());
  return guidanceList(data?.systemPrompts ?? NO_SYSTEM_PROMPTS, data !== undefined, (change) =>
    saveQueue(client).apply((current) => {
      const next = change(current.systemPrompts);
      return next === current.systemPrompts ? current : { ...current, systemPrompts: [...next] };
    }),
  );
}

function withProjectSystemPrompt(
  current: Readonly<Record<string, string>>,
  projectId: string,
  systemPromptId: string | null,
): Record<string, string> {
  const { [projectId]: _previous, ...others } = current;
  return systemPromptId === null ? others : { ...others, [projectId]: systemPromptId };
}

/** The system prompt the person starts a Project's chats with. */
export function useProjectSystemPrompt(projectId: string) {
  const client = useQueryClient();
  const { data } = useQuery(agentRuntimeSettingsQueryOptions());
  return {
    /** Null is the standard one. */
    systemPromptId: data?.projectSystemPrompts[projectId] ?? null,
    choose: (systemPromptId: string | null) =>
      saveQueue(client).apply((current) => ({
        ...current,
        projectSystemPrompts: withProjectSystemPrompt(
          current.projectSystemPrompts,
          projectId,
          systemPromptId,
        ),
      })),
  };
}

/** The one to write next: the one the person left blank, or a new one at the end of their list. */
export function systemPromptToWrite({
  items,
  add,
}: GuidanceList<SavedSystemPrompt>): SavedSystemPrompt {
  const blank = items.find(isSystemPromptBlank);
  if (blank) return blank;
  const prompt = newSystemPrompt();
  void add(prompt);
  return prompt;
}
