import type { IntlShape } from "@/lib/i18n";
import { useIntl } from "@/lib/i18n";
import { AgentInstanceIcon } from "@/components/shared/icons";
import { LinkedPathMark } from "@/components/shared/linked-path-mark";
import { NodexTooltip } from "@/components/ui/tooltip";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import { agentDefinition } from "../../../../shared/agents/registry";
import { instructionAgentLabel } from "../../../../shared/agent-instruction-targets";
import type {
  InstructionFileEntry,
  InstructionFileId,
  InstructionFileReader,
} from "../../../../shared/instruction-files";

/** Whether an Agent reads a file on its turns: it exists, and the Agent reads no other in its place. */
export function readsFile(file: InstructionFileEntry, instanceId: string): boolean {
  return (
    file.exists &&
    file.readers.some((reader) => reader.instanceId === instanceId && reader.readsInstead === null)
  );
}

/** The files Agents read even in a chat whose system prompt leaves files out. */
export function alwaysReadFiles(
  files: readonly InstructionFileEntry[],
): { readonly agent: string; readonly instanceId: string; readonly path: string }[] {
  return files.flatMap((file) =>
    file.scope !== "user"
      ? []
      : file.readers.flatMap(({ agent, instanceId }) => {
          const { label, instructionFiles } = agentDefinition(agent);
          return instructionFiles?.homeAlwaysRead && readsFile(file, instanceId)
            ? [{ agent: label, instanceId, path: file.displayPath }]
            : [];
        }),
  );
}

/** The file every reader of this one reads in its place, if they all read another. */
export function setAsideFor(file: InstructionFileEntry): InstructionFileId | null {
  const instead = file.readers.map(({ readsInstead }) => readsInstead);
  return instead.length > 0 && instead.every((id) => id !== null && id === instead[0])
    ? instead[0]!
    : null;
}

/** The links Agents open to read this file, each once, as people read them. */
export function linksTo(file: InstructionFileEntry): string[] {
  return [...new Set(file.readers.flatMap(({ via }) => (via === null ? [] : [via])))];
}

/** Names the Agents that read a file, as people know them. */
export function useReaderNames(
  readers: readonly InstructionFileReader[],
  { withLinks = false }: { readonly withLinks?: boolean } = {},
): string[] {
  const intl = useIntl();
  const providers = useAgentRuntimeProviders().data ?? [];
  return [...new Set(readers.map(({ instanceId }) => instanceId))].map((instanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    const reader = readers.find((candidate) => candidate.instanceId === instanceId)!;
    const name = provider ? instructionAgentLabel(provider) : agentDefinition(reader.agent).label;
    return withLinks && reader.via !== null
      ? intl.formatMessage(
          { id: "instructions.files.readerVia", defaultMessage: "{agent} through {path}" },
          { agent: name, path: reader.via },
        )
      : name;
  });
}

/** A link's path beside its file: only its name when both are in the same folder. */
function besideFile(link: string, file: string): string {
  const folder = (path: string) =>
    path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
  return folder(link) === folder(file) ? link.slice(folder(link).length + 1) : link;
}

/** The links Agents open to read a file that lives elsewhere, beside the file's own path. */
export function InstructionFileLinks({
  file,
  className,
}: {
  readonly file: InstructionFileEntry;
  readonly className?: string;
}) {
  const intl = useIntl();
  const links = linksTo(file);
  return (
    <LinkedPathMark
      paths={links.map((link) => besideFile(link, file.displayPath))}
      className={className}
      label={intl.formatMessage(
        { id: "instructions.files.linkedFrom", defaultMessage: "Linked from {paths}" },
        { paths: listNames(intl, links) },
      )}
    />
  );
}

function listNames(intl: Pick<IntlShape, "locale">, names: readonly string[]): string {
  return new Intl.ListFormat(intl.locale, { style: "long", type: "conjunction" }).format(names);
}

/** The marks of the Agents that read a file, named by one tooltip. */
export function InstructionFileReaderMarks({
  readers,
}: {
  readonly readers: readonly InstructionFileReader[];
}) {
  const intl = useIntl();
  const names = useReaderNames(readers);
  const unique = readers.filter(
    (reader, index) =>
      readers.findIndex(({ instanceId }) => instanceId === reader.instanceId) === index,
  );
  const label = intl.formatMessage(
    { id: "instructions.files.readBy", defaultMessage: "Read by {agents}" },
    { agents: listNames(intl, names) },
  );
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <span role="img" aria-label={label} className="flex items-center -space-x-1">
        {unique.slice(0, 3).map((reader) => (
          <AgentInstanceIcon
            key={reader.instanceId}
            binding={{ driver: reader.agent, instanceId: reader.instanceId }}
            className="size-3.5 rounded-full bg-(--background) ring-2 ring-(--background)"
          />
        ))}
      </span>
    </NodexTooltip>
  );
}

export interface InstructionFileGroup {
  readonly key: string;
  readonly label: string;
  readonly files: readonly InstructionFileEntry[];
}

/** Files in the Agents' own homes first, then each Project folder's files under its name. */
export function instructionFileGroups(
  files: readonly InstructionFileEntry[],
  intl: Pick<IntlShape, "formatMessage">,
): InstructionFileGroup[] {
  const groups: InstructionFileGroup[] = [];
  const user = files.filter(({ scope }) => scope === "user");
  if (user.length > 0)
    groups.push({
      key: "user",
      label: intl.formatMessage({
        id: "instructions.files.userGroup",
        defaultMessage: "In your Agents’ homes",
      }),
      files: user,
    });
  const roots = [
    ...new Set(files.flatMap(({ scope, root }) => (scope === "project" && root ? [root] : []))),
  ];
  for (const root of roots)
    groups.push({
      key: `project:${root}`,
      label: intl.formatMessage(
        { id: "instructions.files.projectGroup", defaultMessage: "In {folder}" },
        { folder: root.split(/[\\/]/u).filter(Boolean).at(-1) ?? root },
      ),
      files: files.filter((file) => file.scope === "project" && file.root === root),
    });
  return groups;
}
