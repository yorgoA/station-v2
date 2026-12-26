import { STATIONS } from "../../lib/constants/stations";

/** One `<option>` per station, for any station `<select>`. */
export function StationOptions() {
  return (
    <>
      {STATIONS.map((station) => (
        <option key={station.code} value={station.code}>
          {station.label}
        </option>
      ))}
    </>
  );
}
