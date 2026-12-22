const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const WEEKDAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ");

/** A compact age for list rows, in the viewer's local time. */
export const formatAge = (at: number, now: number): string => {
  const elapsed = now - at;
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  const date = new Date(at);
  if (elapsed < 7 * DAY) return WEEKDAYS[date.getDay()] ?? "";
  const monthDay = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? monthDay
    : `${monthDay}, ${date.getFullYear()}`;
};

const clockOf = (date: Date): string =>
  `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;

const isSameDay = (left: Date, right: Date): boolean =>
  left.toDateString() === right.toDateString();

/** A message's time within the stream: the clock today, otherwise the date too. */
export const formatStreamTime = (at: number, now: number): string => {
  const date = new Date(at);
  const clock = clockOf(date);
  return isSameDay(date, new Date(now))
    ? clock
    : `${MONTHS[date.getMonth()]} ${date.getDate()}, ${clock}`;
};

/** A moment near now, only as exact as it needs to be: `16:40`, `Thu 9:00`, `Jan 3`. */
export const formatMoment = (at: number, now: number): string => {
  const date = new Date(at);
  if (isSameDay(date, new Date(now))) return clockOf(date);
  return Math.abs(at - now) < 6 * DAY
    ? `${WEEKDAYS[date.getDay()]} ${clockOf(date)}`
    : `${MONTHS[date.getMonth()]} ${date.getDate()}`;
};

const formatDays = (days: number): string => (days === 1 ? "1 day" : `${days} days`);

/** How long until a coming moment: `42 min`, `3 h 10 min`, `2 days`. */
export const formatCountdown = (at: number, now: number): string => {
  const minutes = Math.max(1, Math.ceil((at - now) / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) {
    const rest = minutes % 60;
    return `${Math.floor(minutes / 60)} h${rest > 0 ? ` ${rest} min` : ""}`;
  }
  return formatDays(Math.round(minutes / (24 * 60)));
};

/** How long ago something was, in words: `just now`, `4 min ago`, `2 h ago`, `3 days ago`. */
export const formatElapsed = (at: number, now: number): string => {
  const elapsed = now - at;
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  return `${formatDays(Math.floor(elapsed / DAY))} ago`;
};
