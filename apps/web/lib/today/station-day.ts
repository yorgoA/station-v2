/**
 * Calendar days as the station lives them. The server runs in UTC, so "today"
 * has to be worked out in the station's own time zone: a payment taken at
 * 00:30 in Lebanon is today's money there, while UTC still says yesterday.
 *
 * A day is passed around as a "YYYY-MM-DD" key. No imports, on purpose: this
 * file is plain date arithmetic and can be run on its own.
 */

export const STATION_TIME_ZONE = "Asia/Beirut";

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function wallClock(instant: Date, timeZone: string) {
  const values: Record<string, number> = {};
  for (const part of partsFormatter(timeZone).formatToParts(instant)) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }
  return values as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** The calendar day `instant` falls on in the zone, e.g. "2026-12-22". */
export function dayKeyInZone(instant: Date, timeZone: string = STATION_TIME_ZONE): string {
  const { year, month, day } = wallClock(instant, timeZone);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** How far the zone's clock is ahead of UTC at `instant`, in milliseconds. */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const { year, month, day, hour, minute, second } = wallClock(instant, timeZone);
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The instant a calendar day begins in the zone. Lebanon moves its clocks at
 * midnight, so the offset is read twice: once to get close, once at the
 * instant found, which is the one that actually applies on a clock-change day.
 */
export function startOfDayInZone(dayKey: string, timeZone: string = STATION_TIME_ZONE): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  const wallAsUtc = Date.UTC(year, month - 1, day);
  const firstGuess = wallAsUtc - zoneOffsetMs(new Date(wallAsUtc), timeZone);
  return new Date(wallAsUtc - zoneOffsetMs(new Date(firstGuess), timeZone));
}

/** Calendar arithmetic on a day key: addDays("2026-12-31", 1) -> "2027-01-01". */
export function addDays(dayKey: string, days: number): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return `${moved.getUTCFullYear()}-${pad2(moved.getUTCMonth() + 1)}-${pad2(moved.getUTCDate())}`;
}

/** Whole days from one day key to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** Month arithmetic on a "YYYY-MM" key: addMonths("2026-12", 1) -> "2027-01". */
export function addMonths(monthKey: string, months: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${moved.getUTCFullYear()}-${pad2(moved.getUTCMonth() + 1)}`;
}
