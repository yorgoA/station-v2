/**
 * The stations, in the order every screen lists them. `code` is the value of
 * `regions.code` in the database; `label` is the name people read on screen.
 *
 * Adding a station: create its row in `regions` (a migration), then add one
 * line here. Every station filter, the add-customer form and the checks on
 * `?region=` read this list.
 */
export const STATIONS = [
  { code: "mrah", label: "Mrah" },
  { code: "printania", label: "Printania" },
  { code: "marchaaya", label: "Mar Chaaya" }
] as const;

export type StationCode = (typeof STATIONS)[number]["code"];

/** What a station filter holds: one station, or all of them. */
export type StationFilter = "all" | StationCode;

export const STATION_CODES: readonly StationCode[] = STATIONS.map((station) => station.code);

/** The first station of the list: what a form starts on before a choice is made. */
export const DEFAULT_STATION_CODE: StationCode = STATIONS[0].code;

export function isStationCode(value: unknown): value is StationCode {
  return STATIONS.some((station) => station.code === value);
}

export function isStationFilter(value: unknown): value is StationFilter {
  return value === "all" || isStationCode(value);
}

/** A `?region=` value as a filter: anything that is not a station means all. */
export function toStationFilter(value: unknown): StationFilter {
  return isStationCode(value) ? value : "all";
}

/** The name to show for a station code; an unknown code is shown as it is. */
export function stationLabel(code: string): string {
  return STATIONS.find((station) => station.code === code)?.label ?? code;
}
