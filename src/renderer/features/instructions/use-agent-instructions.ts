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
  type AgentInstructionsSettings,
} from "../../../shared/agent-instructions-settings";
import { createUuidV7 } from "../../../shared/uuid-v7";
import {
  createInstructionSaveQueue,
  type InstructionSaveQueue,
  type InstructionsChange,
} from "./instruction-save-queue";

export type { InstructionsChange } from "./instruction-save-queue";

const settingsKey = agentRuntimeSettingsQueryOptions().queryKey;

/** One save queue per Query client, shared by every page that edits instructions. */
const queues = new WeakMap<QueryClient, InstructionSaveQueue>();

function saveQueue(client: QueryClient): InstructionSaveQueue {
  let queue = queues.get(client);
  if (queue) return queue;
  queue = createInstructionSaveQueue({
    current: () => client.getQueryData(settingsKey)?.instructions,
    show: (instructions) =>
      client.setQueryData(settingsKey, (settings) =>
        settings ? { ...settings, instructions } : settings,
      ),
    read: async () => (await readAgentRuntimeSettings()).instructions,
    write: async (instructions) =>
      (await updateAgentRuntimeSettings(client, { instructions })).instructions,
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

export interface AgentInstructionsModel {
  readonly settings: AgentInstructionsSettings;
  readonly ready: boolean;
  readonly change: (change: InstructionsChange) => Promise<boolean>;
  /** Replaces one instruction with what `update` makes of it. */
  readonly update: (
    id: string,
    update: (instruction: AgentInstruction) => AgentInstruction,
  ) => Promise<boolean>;
  readonly add: (instruction: AgentInstruction) => Promise<boolean>;
  readonly remove: (id: string) => Promise<boolean>;
  /** Places a copy right after the original and returns the copy's id. */
  readonly duplicate: (id: string) => string | null;
  /** Moves an instruction one place earlier or later in the order Agents read them. */
  readonly move: (id: string, step: -1 | 1) => Promise<boolean>;
}

/** The person's instructions, and every edit to them, saved as soon as it is made. */
export function useAgentInstructions(): AgentInstructionsModel {
  const client = useQueryClient();
  const query = useQuery(agentRuntimeSettingsQueryOptions());
  const settings = query.data?.instructions ?? DEFAULT_AGENT_INSTRUCTIONS_SETTINGS;
  const change = (next: InstructionsChange) => saveQueue(client).apply(next);
  const mapList = (map: (list: readonly AgentInstruction[]) => AgentInstruction[] | null) =>
    change((current) => {
      const instructions = map(current.instructions);
      return instructions ? { ...current, instructions } : current;
    });
  return {
    settings,
    ready: query.data !== undefined,
    change,
    update: (id, update) =>
      mapList((list) =>
        list.some((instruction) => instruction.id === id)
          ? list.map((instruction) => (instruction.id === id ? update(instruction) : instruction))
          : null,
      ),
    add: (instruction) => mapList((list) => [...list, instruction]),
    remove: (id) => mapList((list) => list.filter((instruction) => instruction.id !== id)),
    duplicate: (id) => {
      const original = settings.instructions.find((instruction) => instruction.id === id);
      if (!original) return null;
      const copy = { ...original, id: createUuidV7() };
      void mapList((list) => {
        const index = list.findIndex((instruction) => instruction.id === id);
        return index < 0 ? null : [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
      });
      return copy.id;
    },
    move: (id, step) =>
      mapList((list) => {
        const index = list.findIndex((instruction) => instruction.id === id);
        const target = index + step;
        if (index < 0 || target < 0 || target >= list.length) return null;
        const next = [...list];
        [next[index], next[target]] = [next[target]!, next[index]!];
        return next;
      }),
  };
}
