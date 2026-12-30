import type { PlaceChoice, PlaceOption } from "../../../lib/billing/entry-places";

type PlaceSelectProps = {
  id: string;
  label: string;
  allLabel: string;
  noneLabel: string;
  options: PlaceOption[];
  value: PlaceChoice;
  onChange: (choice: PlaceChoice) => void;
};

/** The Building or the Box list, with what is left to enter in each. Hidden when no customer has one. */
export function PlaceSelect({ id, label, allLabel, noneLabel, options, value, onChange }: PlaceSelectProps) {
  if (!options.some((option) => option.key !== "")) return null;
  return (
    <label htmlFor={id}>
      {label}
      <select
        id={id}
        value={value === null ? "all" : `place:${value}`}
        onChange={(e) => onChange(e.target.value === "all" ? null : e.target.value.slice("place:".length))}
      >
        <option value="all">{allLabel}</option>
        {options.map((option) => (
          <option key={option.key} value={`place:${option.key}`}>
            {option.key === "" ? noneLabel : option.label} (
            {option.left === 0 ? "done" : `${option.left} left`})
          </option>
        ))}
      </select>
    </label>
  );
}
