/**
 * A file on the computer that a message points at. A phone cannot open it, so it reads as the
 * file's name and place, by the rules a desktop labels it with, instead of as a link.
 */
interface FilePlace {
  readonly path: string;
  readonly line?: string;
  readonly endLine?: string;
}

/** Where a path ends and its authored location begins: `a.ts:12`, `a.ts:12:3-14` or `a.ts#L12-L14`. */
const LOCATION =
  /(?:#L(\d+)(?:C\d+)?(?:[-–]L?(\d+)(?:C\d+)?)?|:(\d+)(?::\d+)?(?:[-–](\d+)(?::\d+)?)?)$/u;

const readPlace = (source: string): FilePlace => {
  const match = LOCATION.exec(source);
  if (!match) return { path: source };
  return {
    path: source.slice(0, match.index),
    line: match[1] ?? match[3],
    endLine: match[2] ?? match[4],
  };
};

const decoded = (path: string): string => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

const parts = (path: string): readonly string[] => path.split(/[\\/]+/u).filter(Boolean);

/** Whether one path is the end of the other, as `src/a.ts` is of `/work/src/a.ts`. */
const samePath = (left: string, right: string): boolean => {
  const [short, long] = [parts(left), parts(right)].sort((a, b) => a.length - b.length);
  if (!short?.length || !long) return false;
  return short.every(
    (part, index) => part.toLowerCase() === long[long.length - short.length + index]?.toLowerCase(),
  );
};

const locationText = ({ line, endLine }: FilePlace): string => {
  if (!line) return "";
  return endLine && endLine !== line ? ` (lines ${line}-${endLine})` : ` (line ${line})`;
};

const code = (text: string): string => {
  const runs = text.match(/`+/gu);
  if (!runs) return `\`${text}\``;
  const ticks = "`".repeat(Math.max(...runs.map((run) => run.length)) + 1);
  return `${ticks} ${text} ${ticks}`;
};

/** The Markdown a phone shows for a file, given the words the message used for it, if any. */
export const fileMention = (target: string, label = ""): string => {
  const place = readPlace(decoded(target.replace(/^file:\/\/(?:localhost)?(?=\/)/iu, "")));
  const location = locationText(place);
  const words = label.replaceAll("`", "").trim();
  const named = readPlace(words).path;
  if (!words || words === target || named === place.path)
    return code(parts(place.path).at(-1) ?? place.path) + location;
  if (samePath(named, place.path)) return code(named) + location;
  return location && label.endsWith(location) ? label : label + location;
};

/** Whether a link's address is a file's path: an address with a scheme goes somewhere else. */
export const isFileTarget = (target: string): boolean => {
  // `a.ts:12` is a place in a file, though `a.ts:` alone could be a scheme.
  const { path } = readPlace(target);
  return (
    /^(?:file:\/\/\/|file:\/\/localhost\/|[A-Za-z]:[\\/])/iu.test(path) ||
    (!/^(?:[A-Za-z][\w+.-]*:|#|\/\/|www\.)/u.test(path) && /[\\/.]/u.test(path))
  );
};
