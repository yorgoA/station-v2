import type { BillingEntryRow } from "../types/billing";

/**
 * The Building and Box filters of the reading entry page. They are linked: a
 * chosen building leaves only its own boxes in the Box list, and a chosen box
 * leaves only its own buildings in the Building list.
 *
 * They only choose which customers are on screen. The draft, the checks and the
 * submission always work on every customer of the station.
 */

/** The key of a building or a box; "" = the customers who have none; null = all of them. */
export type PlaceChoice = string | null;

export type PlaceOption = {
  key: string;
  label: string;
  /** Customers of this place who still miss something. */
  left: number;
};

type PlaceRow = Pick<BillingEntryRow, "id" | "building" | "boxNumber">;

function placeLabel(value?: string): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

/** "Bldg A" and "bldg  a" are the same place, typed twice. */
function placeKey(value?: string): string {
  return placeLabel(value).toLowerCase();
}

function placeOptions<Row extends PlaceRow>(
  rows: Row[],
  isListed: (row: Row) => boolean,
  placeOf: (row: Row) => string | undefined,
  isUnfinished: (row: Row) => boolean
): PlaceOption[] {
  // Names come from every row, so a place typed two ways keeps one name whatever is chosen.
  const labels = new Map<string, string>();
  const byKey = new Map<string, PlaceOption>();
  for (const row of rows) {
    const key = placeKey(placeOf(row));
    if (!labels.has(key)) labels.set(key, placeLabel(placeOf(row)));
    if (!isListed(row)) continue;
    const option = byKey.get(key) ?? { key, label: labels.get(key) ?? "", left: 0 };
    if (isUnfinished(row)) option.left += 1;
    byKey.set(key, option);
  }
  // Box 2 before box 10, and the customers without one last.
  return [...byKey.values()].sort((a, b) =>
    a.key === "" ? 1 : b.key === "" ? -1 : a.label.localeCompare(b.label, undefined, { numeric: true })
  );
}

export function linkEntryPlaces<Row extends PlaceRow>(
  rows: Row[],
  choice: { building: PlaceChoice; box: PlaceChoice },
  isUnfinished: (row: Row) => boolean
) {
  const inBuilding = (row: Row, building: PlaceChoice) =>
    building === null || placeKey(row.building) === building;
  const inBox = (row: Row, box: PlaceChoice) => box === null || placeKey(row.boxNumber) === box;

  // A choice that matches nobody (another month was opened, a customer moved) counts as "all".
  const building = rows.some((row) => inBuilding(row, choice.building)) ? choice.building : null;
  const box = rows.some((row) => inBuilding(row, building) && inBox(row, choice.box)) ? choice.box : null;

  return {
    building,
    box,
    buildings: placeOptions(
      rows,
      (row) => inBox(row, box),
      (row) => row.building,
      isUnfinished
    ),
    boxes: placeOptions(
      rows,
      (row) => inBuilding(row, building),
      (row) => row.boxNumber,
      isUnfinished
    ),
    shownRows: rows.filter((row) => inBuilding(row, building) && inBox(row, box))
  };
}
