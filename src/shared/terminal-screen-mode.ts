export type AlternateScreenMode = 47 | 1047 | 1049;

export interface TerminalScreenMode {
  readonly alternate: AlternateScreenMode | null;
  readonly partial?: string;
}

const DEC = /\x1b\[\?([0-9;]+)([hl])/g;
const PARTIAL_DEC = /\x1b(?:\[(?:\?[0-9;]*)?)?$/;

/** Follow mode changes across PTY batch boundaries, even after the replay tail rolls over. */
export function advanceTerminalScreenMode(
  current: TerminalScreenMode,
  data: string,
): TerminalScreenMode {
  const escape = data.lastIndexOf("\x1b");
  const hasPartial = escape !== -1 && PARTIAL_DEC.test(data.slice(escape));
  if (
    current.partial === undefined &&
    !data.includes("\x1b[?") &&
    !data.includes("\x1bc") &&
    !hasPartial
  ) {
    return current;
  }

  const joined = (current.partial ?? "") + data;
  let alternate = current.alternate;
  let lastChange = -1;
  for (const match of joined.matchAll(DEC)) {
    for (const param of match[1]?.split(";") ?? []) {
      if (param !== "47" && param !== "1047" && param !== "1049") continue;
      alternate = match[2] === "h" ? (Number(param) as AlternateScreenMode) : null;
      lastChange = match.index;
    }
  }
  if (joined.lastIndexOf("\x1bc") > lastChange) alternate = null;
  const partial = joined.match(PARTIAL_DEC)?.[0];
  return {
    alternate,
    ...(partial !== undefined && partial.length <= 1_024 ? { partial } : {}),
  };
}
