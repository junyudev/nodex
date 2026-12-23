import {
  PlusMd20Glyph,
  Bell16Glyph,
  ChatBubble16Glyph,
  XmarkMd20Glyph,
  ChevronDownMd20Glyph,
  ChevronRightMd20Glyph,
  ChevronLeftLg16Glyph,
  CheckmarkMd20Glyph,
  Clock16Glyph,
  ClockArrowRotateCounterclockwise16Glyph,
  ExclamationMarkTriangle16Glyph,
  Terminal20Glyph,
  DocumentText20Glyph,
  Globe20Glyph,
  ListBullet20Glyph,
  Photo20Glyph,
  Camera16Glyph,
  Trash16Glyph,
  Archive16Glyph,
  ArrowUturnLeft20Glyph,
  Link20Glyph,
  Brain16Glyph,
  SquareOnSquare20Glyph,
} from "../../src/renderer/components/shared/icons/outline-glyphs";
import {
  UpArrowIcon,
  DownArrowIcon,
  GenericAgentIcon,
  InboxIcon,
  SlashModelIcon,
  StopIcon,
  SlashReasoningIcon,
  WorktreeStatusIcon,
  QueuedFollowUpIcon,
  PageIcon,
  BoardIcon,
  PluginsIcon,
} from "../../src/renderer/components/shared/icons/app-icons";
import {
  EllipsisIcon,
  MagnifyingGlassIcon,
  LaptopIcon,
  BranchIcon,
  FolderIcon,
  GearIcon,
} from "../../src/renderer/components/shared/icons/customize-action-icons";
import {
  AntigravityArchIcon,
  ApiKeyIcon,
  DeepSeekIcon,
  GlmIcon,
  KimiIcon,
  MiniMaxIcon,
} from "../../src/renderer/components/shared/icons/brand-marks";
import {
  ClaudeIcon,
  OpenAIIcon,
  OpenCodeIcon,
} from "../../src/renderer/components/shared/icons/provider-icons";
import {
  AppActivityIcon,
  PencilActivityIcon,
  ReadingActivityIcon,
  SkillIcon,
} from "../../src/renderer/components/shared/icons/activity-icons";
import {
  ImportantIcon,
  ImportantFilledIcon,
  NoteIcon,
  TodoIcon,
  QuestionIcon,
  SendToChatIcon,
  DispatchIcon,
  PauseIcon,
} from "../../src/renderer/components/shared/icons/canonical-icons";
import type { IconGlyph } from "../../packages/mobile/src/ui/icon-glyphs";

/** Edit phone → desktop choices here, then run `vp run mobile:icons:generate`. */
export const MOBILE_ICON_COMPONENTS = {
  plus: { PlusMd20Glyph },
  arrowUp: { UpArrowIcon },
  arrowDown: { DownArrowIcon },
  bell: { Bell16Glyph },
  inbox: { InboxIcon },
  chat: { ChatBubble16Glyph },
  search: { MagnifyingGlassIcon },
  more: { EllipsisIcon },
  close: { XmarkMd20Glyph },
  chevronDown: { ChevronDownMd20Glyph },
  chevronRight: { ChevronRightMd20Glyph },
  chevronLeft: { ChevronLeftLg16Glyph },
  check: { CheckmarkMd20Glyph },
  clock: { Clock16Glyph },
  history: { ClockArrowRotateCounterclockwise16Glyph },
  warning: { ExclamationMarkTriangle16Glyph },
  terminal: { Terminal20Glyph },
  file: { DocumentText20Glyph },
  globe: { Globe20Glyph },
  list: { ListBullet20Glyph },
  tool: { AppActivityIcon },
  // What an Agent's step did or acted on, as the desktop marks it in a transcript.
  read: { ReadingActivityIcon },
  edit: { PencilActivityIcon },
  skill: { SkillIcon },
  page: { PageIcon },
  database: { BoardIcon },
  plugin: { PluginsIcon },
  copy: { SquareOnSquare20Glyph },
  // The desktop /model command uses this cube; its composer model trigger is text-only.
  agent: { SlashModelIcon },
  photo: { Photo20Glyph },
  camera: { Camera16Glyph },
  star: { ImportantIcon },
  starFilled: { ImportantFilledIcon },
  trash: { Trash16Glyph },
  archive: { Archive16Glyph },
  undo: { ArrowUturnLeft20Glyph },
  laptop: { LaptopIcon },
  branch: { BranchIcon },
  link: { Link20Glyph },
  folder: { FolderIcon },
  thought: { Brain16Glyph },
  stop: { StopIcon },
  reasoning: { SlashReasoningIcon },
  settings: { GearIcon },
  // A chat that is about no folder: the chat itself, so it never reads as one more Project.
  noProject: { ChatBubble16Glyph },
  worktree: { WorktreeStatusIcon },
  queue: { QueuedFollowUpIcon },
  // What the desktop Inbox marks its decisions and Turns with.
  note: { NoteIcon },
  todo: { TodoIcon },
  question: { QuestionIcon },
  sendToChat: { SendToChatIcon },
  run: { DispatchIcon },
  pause: { PauseIcon },
  apiKey: { ApiKeyIcon },
  otherAgent: { GenericAgentIcon },
} as const;

/** The brands an account's usage belongs to, drawn in one ink so a row of rings stays quiet. */
export const MOBILE_BRAND_MARKS = {
  openai: { OpenAIIcon },
  claude: { ClaudeIcon },
  antigravity: { AntigravityArchIcon },
  opencode: { OpenCodeIcon },
  deepseek: { DeepSeekIcon },
  moonshot: { KimiIcon },
  zhipu: { GlmIcon },
  minimax: { MiniMaxIcon },
} as const;

/** What no desktop icon component draws. */
export const LOCAL_MOBILE_GLYPHS = {
  /** The desktop shows WorkBuddy's color picture; this is the figure in it, without its tile. */
  workbuddy: {
    viewBox: "0 0 24 24",
    paths: [
      {
        d: "M18.456 2.031c.235-.21.25-.219.422-.23.28-.02.535.115.971.512 1.019.925 2.437 2.827 3.318 4.452l.34.63.482.24c.464.235 1.226.715 1.544.973.144.12.165.122.315.064.675-.263 1.642.086 2.495.904.768.736 1.504 1.994 1.786 3.044.041.17.096.533.116.803.064.95-.24 1.708-.827 2.052-.12.069-.128.088-.125.386.027 1.423-.356 2.842-1.126 4.227-.87 1.555-2.418 3.163-4.513 4.679-1.126.819-3.788 2.37-4.991 2.915-2.884 1.298-5.196 1.795-7.204 1.55-1.197-.146-2.553-.613-3.355-1.156-.211-.146-.245-.155-.406-.109-.859.247-1.983-.26-2.938-1.32-.381-.424-.996-1.465-1.196-2.022-.461-1.303-.37-2.48.245-3.182.159-.181.164-.189.129-.493a12 12 0 0 1-.057-1.71l.02-.445-.666-1.18c-1.033-1.838-1.69-3.381-1.943-4.56-.133-.647-.125-.934.039-1.146.1-.128.428-.261.823-.335.994-.174 3.162-.016 5.575.41l.25.044.551-.488c.914-.81 1.522-1.263 2.642-1.962 1.166-.73 2.483-1.33 3.967-1.806l.475-.152.262-.687c.937-2.473 1.896-4.295 2.58-4.902m-7.845 12.67c-1.059.61-1.588.916-1.977 1.259a5.21 5.21 0 0 0-1.494 5.57c.165.491.47 1.02 1.082 2.08.61 1.058.917 1.587 1.26 1.976a5.21 5.21 0 0 0 5.571 1.493c.491-.165 1.02-.471 2.079-1.082l6.09-3.516c1.058-.611 1.587-.916 1.976-1.259a5.21 5.21 0 0 0 1.492-5.572c-.165-.491-.47-1.02-1.082-2.079-.611-1.058-.916-1.588-1.259-1.976a5.21 5.21 0 0 0-5.571-1.493c-.491.165-1.02.47-2.08 1.082z",
      },
      {
        d: "M13.882 18.795a1.203 1.203 0 0 0-2.083 1.203l1.295 2.243a1.203 1.203 0 1 0 2.083-1.203zm6.49-3.747a1.203 1.203 0 1 0-2.083 1.203l1.295 2.243a1.203 1.203 0 0 0 2.083-1.203z",
      },
    ],
  },
  /** The desktop has no QR viewfinder. */
  scan: {
    viewBox: "0 0 20 20",
    paths: [
      "M4 7V5a1 1 0 0 1 1-1h2",
      "M13 4h2a1 1 0 0 1 1 1v2",
      "M16 13v2a1 1 0 0 1-1 1h-2",
      "M7 16H5a1 1 0 0 1-1-1v-2",
      "M4 10h12",
    ].map((d) => ({
      d,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.33,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    })),
  },
} as const satisfies Record<string, IconGlyph>;
