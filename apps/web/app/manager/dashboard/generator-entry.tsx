"use client";

import { useEffect, useState, type FormEvent } from "react";
import { formatNumber } from "../../../lib/format";
import {
  clearLegacyGeneratorKwh,
  readLegacyGeneratorKwh,
  saveGeneratorKwh
} from "../../../lib/reports/generator-readings";
import { STATION_TIME_ZONE } from "../../../lib/today/station-day";
import type { ManagerGeneratorReading } from "../../../lib/types/manager-month";

type GeneratorEntryProps = {
  monthKey: string;
  monthLabel: string;
  readings: ManagerGeneratorReading[];
  /** Called once a value is saved, to read the month again. */
  onSaved: () => Promise<void>;
};

function savedOn(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: STATION_TIME_ZONE
  }).format(new Date(iso));
}

function GeneratorRow({
  monthKey,
  reading,
  onSaved
}: {
  monthKey: string;
  reading: ManagerGeneratorReading;
  onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(reading.generatorKwh === null);
  const [draft, setDraft] = useState(reading.generatorKwh === null ? "" : String(reading.generatorKwh));
  /** True while the box shows a value this browser kept from before it was saved in the database. */
  const [keptOnThisDevice, setKeptOnThisDevice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = `generator-kwh-${reading.code}`;

  useEffect(() => {
    if (reading.generatorKwh !== null) {
      // The database has the value: the browser's old copy is no longer needed.
      clearLegacyGeneratorKwh(reading.code, monthKey);
      return;
    }
    const kept = readLegacyGeneratorKwh(reading.code, monthKey);
    if (kept !== null) {
      setDraft(String(kept));
      setKeptOnThisDevice(true);
    }
  }, [monthKey, reading.code, reading.generatorKwh]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const kwh = Number(draft);
    if (draft.trim() === "" || !Number.isFinite(kwh) || kwh <= 0) {
      setError("Type the kWh the generator produced, above 0.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveGeneratorKwh(monthKey, reading.code, kwh);
      clearLegacyGeneratorKwh(reading.code, monthKey);
      setKeptOnThisDevice(false);
      await onSaved();
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The generator kWh could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  if (!editing && reading.generatorKwh !== null) {
    return (
      <li>
        <span className="glance-generator-name">{reading.name}</span>
        <span className="glance-generator-value">
          {formatNumber(reading.generatorKwh, { maxDecimals: 1 })} kWh
          {reading.enteredAt ? <span className="muted"> · saved {savedOn(reading.enteredAt)}</span> : null}
        </span>
        <button
          type="button"
          onClick={() => {
            setDraft(String(reading.generatorKwh));
            setEditing(true);
          }}
        >
          Change
        </button>
      </li>
    );
  }

  return (
    <li>
      <label className="glance-generator-name" htmlFor={inputId}>
        {reading.name}
      </label>
      <form className="glance-generator-form" onSubmit={save}>
        <input
          id={inputId}
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          placeholder="kWh produced"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={saving}
          aria-describedby={error || keptOnThisDevice ? `${inputId}-note` : undefined}
        />
        <button type="submit" className="success-btn" disabled={saving}>
          {saving ? "Saving..." : "Save"}
        </button>
        {reading.generatorKwh !== null ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setEditing(false);
              setError(null);
            }}
          >
            Cancel
          </button>
        ) : null}
      </form>
      {error ? (
        <p id={`${inputId}-note`} className="glance-generator-note is-error" role="alert">
          {error}
        </p>
      ) : keptOnThisDevice ? (
        <p id={`${inputId}-note`} className="glance-generator-note">
          Typed earlier on this device and not saved yet. Check it, then press Save.
        </p>
      ) : null}
    </li>
  );
}

/** One box per region to type what the generator produced that month. Saved in the database. */
export function GeneratorEntry({ monthKey, monthLabel, readings, onSaved }: GeneratorEntryProps) {
  return (
    <div className="card glance-generator" id="glance-generator">
      <h4>Generator kWh for {monthLabel}</h4>
      <p className="muted">
        Typed once a month for each generator. It is saved for every device, and the loss is worked out from
        it.
      </p>
      <ul>
        {readings.map((reading) => (
          <GeneratorRow
            key={`${monthKey}|${reading.code}`}
            monthKey={monthKey}
            reading={reading}
            onSaved={onSaved}
          />
        ))}
      </ul>
    </div>
  );
}
