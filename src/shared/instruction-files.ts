import { z } from "zod";

/**
 * The instruction files Agents read from their own homes and from a Project's folders, such as
 * `~/.claude/CLAUDE.md` or a repository's `AGENTS.md`. The files on disk stay the authority:
 * Nodex lists them, says which Agents read each one, and edits them in place.
 */
export const InstructionFilesContextSchema = z.object({
  hostId: z.string().min(1),
  /** The Project whose source folders add their files, or null for the Agents' own homes only. */
  projectId: z.string().min(1).nullable(),
});
export type InstructionFilesContext = z.infer<typeof InstructionFilesContextSchema>;

export type InstructionFileId = string;
export type InstructionFileRevision = string;

/** One provider instance that reads a file. */
export interface InstructionFileReader {
  /** The driver of the reader's Agent definition, which says where that Agent reads. */
  readonly agent: string;
  readonly instanceId: string;
  /**
   * Another file this reader reads in this one's place while that file exists, such as Codex
   * reading `AGENTS.override.md` instead of `AGENTS.md`. Other readers of the same file are not
   * affected, so this belongs to the reader, not the file.
   */
  readonly readsInstead: InstructionFileId | null;
  /**
   * The path the reader opens when it is a link to this file, or lies in a linked folder, as
   * people read it: an Agent follows links, so a link is the file it leads to. Null when the
   * reader opens the file at its own path.
   */
  readonly via: string | null;
}

export interface InstructionFileEntry {
  readonly id: InstructionFileId;
  /** Absolute path on the host. */
  readonly path: string;
  /** The path as people read it, with the home folder shortened to `~`. */
  readonly displayPath: string;
  /** `user` files live in an Agent's own home; `project` files in one of the Project's folders. */
  readonly scope: "user" | "project";
  /** The Project folder a `project` file belongs to. */
  readonly root: string | null;
  readonly readers: readonly InstructionFileReader[];
  /** A missing file is listed where its Agents would look, so the person can create it. */
  readonly exists: boolean;
  readonly writable: boolean;
  /** Characters in the file, or null when it does not exist or could not be read. */
  readonly characters: number | null;
  readonly readError: string | null;
}

export interface InstructionFilesSnapshot {
  readonly generation: string;
  readonly files: readonly InstructionFileEntry[];
}

export interface InstructionFileDocument {
  readonly fileId: InstructionFileId;
  readonly markdown: string;
  /** Null while the file does not exist; writing against null creates it. */
  readonly revision: InstructionFileRevision | null;
  readonly writable: boolean;
}

/** Results read the same way as skill files' do, so one file editor serves both. */
export type InstructionFileResult<T> =
  | { readonly status: "ok"; readonly value: T }
  | {
      readonly status: "failed";
      readonly code: "invalid_input" | "unavailable" | "unsafe" | "read_only" | "too_large" | "io";
      readonly message: string;
    };
export type InstructionFileSaveResult =
  | InstructionFileResult<InstructionFileDocument>
  | { readonly status: "conflict"; readonly document: InstructionFileDocument };

export interface InstructionFilesChangedEvent {
  readonly subscriptionId: string;
}

/** Instruction files are prompts read every turn; anything larger is not one. */
export const MAX_INSTRUCTION_FILE_BYTES = 512 * 1024;

const id = z.string().min(1).max(512);
const target = InstructionFilesContextSchema.extend({ fileId: id });

export const instructionFilesInput = {
  list: InstructionFilesContextSchema,
  readDocument: target,
  /** Writes against the revision the editor read; a null base creates a missing file. */
  writeDocument: target.extend({
    baseRevision: id.nullable(),
    markdown: z.string().max(MAX_INSTRUCTION_FILE_BYTES),
  }),
  watchStart: InstructionFilesContextSchema,
  watchStop: z.object({ subscriptionId: id }),
};
export type InstructionFilesInput<K extends keyof typeof instructionFilesInput> = z.input<
  (typeof instructionFilesInput)[K]
>;
