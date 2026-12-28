/** The word each vendor starts its model names with. */
const VENDOR_WORDS = {
  // Claude Code also names a family on its own, as `opus`.
  claude: "claude|(?:opus|sonnet|haiku|fable)(?=$|[-_]\\d)",
  openai: "gpt|chatgpt|codex|o[1-9]",
  gemini: "gemini",
  grok: "grok",
  deepseek: "deepseek",
  qwen: "qwen|qwq|qvq",
  glm: "glm|chatglm",
  kimi: "kimi|moonshot",
  minimax: "minimax|abab",
  doubao: "doubao",
  hunyuan: "hunyuan",
  step: "step",
  mimo: "mimo",
  ernie: "ernie",
  mistral: "mistral|mixtral|ministral|magistral|codestral|devstral",
  llama: "llama",
} as const;

export type ModelVendor = keyof typeof VENDOR_WORDS;

const VENDORS = Object.keys(VENDOR_WORDS) as ModelVendor[];
/** The first such word standing on its own: `stepwise` and `team-chat` name no vendor. */
const VENDOR_PATTERN = new RegExp(
  `(?<![a-z0-9])(?:${VENDORS.map((vendor) => `(?<${vendor}>${VENDOR_WORDS[vendor]})`).join("|")})(?![a-z])`,
  "iu",
);

/**
 * What an ID says beyond the model itself: where it is served from, which build it is and which
 * snapshot. A date must look like one, so `gpt-4-1106-preview` keeps its version.
 */
const SERVING_DETAILS = [
  /^.*\//u,
  /^(?:[a-z][a-z0-9-]*\.)+(?=[a-z])/iu,
  /^(?:\[[^\]]*\]|【[^】]*】)\s*/u,
  /\[[^\]]*\]$/u,
  /@[^@]*$/u,
  /-v\d+:\d+$/iu,
  /[-_]latest$/iu,
  /[-_](?:(?:20)?2\d[01]\d[0-3]\d|(?:20\d\d-)?[01]\d-[0-3]\d)(?=$|:)/u,
] as const;

const SPELLINGS: Readonly<Record<string, string>> = {
  gpt: "GPT",
  chatgpt: "ChatGPT",
  glm: "GLM",
  chatglm: "ChatGLM",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  mimo: "MiMo",
  ernie: "ERNIE",
  qwq: "QwQ",
  qvq: "QVQ",
  oss: "OSS",
  vl: "VL",
};

function spellWord(word: string): string {
  const letters = /^[a-z]*/iu.exec(word)![0];
  const spelling = SPELLINGS[letters.toLowerCase()];
  if (spelling) return spelling + word.slice(letters.length);
  // A word the ID already capitalizes is spelled the way its vendor spells it, as is `o3`.
  if (/[A-Z]/u.test(word) || /^o\d/u.test(word)) return word;
  // Sizes: `70b`, `8x7b`, `128k`.
  if (/^\d+(?:x\d+)?[bkm]$/u.test(word)) return word.slice(0, -1) + word.slice(-1).toUpperCase();
  // Versions: `v4.1`, `k3`, `r1`.
  if (/^[a-z]\d/u.test(word)) return word.toUpperCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export interface IdentifiedModel {
  /** Who made the model; null when its ID does not say. */
  readonly vendor: ModelVendor | null;
  readonly name: string;
}

/**
 * Who made a model and what people call it, read from its ID however a gateway writes it:
 * `us.anthropic.claude-sonnet-5-6-v1:0` is Claude's `Sonnet 5.6`, `openai/gpt-6.1-sol` is OpenAI's
 * `GPT-6.1 Sol`. An ID that names no known vendor keeps its own spelling, because reshaping what
 * is not understood only makes it harder to recognize.
 */
export function identifyModel(id: string): IdentifiedModel {
  const base = SERVING_DETAILS.reduce<string>((text, detail) => text.replace(detail, ""), id);
  const words = VENDOR_PATTERN.exec(base)?.groups;
  const vendor = words ? VENDORS.find((candidate) => words[candidate]) : undefined;
  if (!vendor) return { vendor: null, name: id };
  const name = base
    // `v3p1` and `5-6` are the versions `v3.1` and `5.6`; a size, as in `3-70b`, is its own word.
    .replace(/(?<=\d)p(?=\d)/gu, ".")
    .replace(/(?<=[-_]v?\d)[-_](?=\d{1,2}(?:$|[-_:]))/giu, ".")
    .split(/[-_:\s]+/u)
    .filter(Boolean)
    .map(spellWord)
    .join(" ")
    .replace(/^(GPT|ChatGPT|GLM) (?=\d)/u, "$1-")
    // Claude's families are known by their own names, as Claude Code lists them.
    .replace(/^Claude (?=(?:Opus|Sonnet|Haiku|Fable)\b)/u, "");
  return { vendor, name };
}
