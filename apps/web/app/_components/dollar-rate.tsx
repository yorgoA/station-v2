"use client";

import { useEffect, useState } from "react";
import { formatNumber } from "../../lib/format";
import { DEFAULT_DOLLAR_RATE, isValidDollarRate, MIN_DOLLAR_RATE } from "../../lib/settings/dollar-rate";

type DollarRateProps = {
  /** LBP for 1 USD. */
  rate: number;
  /** Manager and employee can change it; everyone else only reads it. */
  canEdit: boolean;
  onSaved?: (rate: number) => void;
};

/** "1 USD = 87 000 LBP", with a Change button for those who may change it. */
export function DollarRate({ rate, canEdit, onSaved }: DollarRateProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const next = Number(draft);
    if (!isValidDollarRate(next)) {
      setError(`Enter how many LBP make 1 USD, for example ${formatNumber(DEFAULT_DOLLAR_RATE)}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/dollar-rate", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate: next })
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(payload.error ?? "The rate could not be saved.");
        return;
      }
      setEditing(false);
      onSaved?.(next);
    } catch {
      setError("The rate could not be saved. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <p className="dollar-rate">
        <span>
          1 USD = <strong>{formatNumber(rate, { maxDecimals: 2 })}</strong> LBP
        </span>
        {canEdit ? (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setDraft(String(rate));
              setError(null);
              setEditing(true);
            }}
          >
            Change
          </button>
        ) : null}
      </p>
    );
  }

  return (
    <form
      className="dollar-rate is-editing"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label htmlFor="dollar-rate-input">1 USD =</label>
      <input
        id="dollar-rate-input"
        type="number"
        inputMode="numeric"
        min={MIN_DOLLAR_RATE}
        step="any"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onFocus={(event) => event.target.select()}
        disabled={saving}
        autoFocus
      />
      <span>LBP</span>
      <button type="submit" className="success-btn" disabled={saving}>
        {saving ? "Saving..." : "Save"}
      </button>
      <button type="button" onClick={() => setEditing(false)} disabled={saving}>
        Cancel
      </button>
      {error ? (
        <span className="dollar-rate-error" role="alert">
          {error}
        </span>
      ) : null}
    </form>
  );
}

/** The same control for a page that does not already know the rate: it reads it itself. */
export function DollarRateCard() {
  const [rate, setRate] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/dollar-rate", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load the dollar rate.");
        const payload = (await response.json()) as { rate: number };
        if (!cancelled) setRate(payload.rate);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Dollar rate</h3>
      {rate !== null ? (
        <DollarRate rate={rate} canEdit onSaved={setRate} />
      ) : (
        <p className="muted">{failed ? "The dollar rate could not be loaded." : "Loading..."}</p>
      )}
      <p className="muted" style={{ marginBottom: 0 }}>
        Used to show amounts in dollars on the manager and owner screens. Bills stay in LBP.
      </p>
    </div>
  );
}
