"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { AppShell } from "../../_components/app-shell";
import { managerNavItems } from "../../_components/role-nav";
import { formatNumber, formatUsd, lbpToUsd } from "../../../lib/format";
import type { ManagerLossList } from "../../../lib/types/manager-lists";
import {
  ListBar,
  ShowAll,
  monthLabel,
  plural,
  scopeQuery,
  useFirstRows,
  useList,
  useListParams,
  useScrollToHash
} from "../_lists/list-kit";

/**
 * Where the energy of the month went, behind the energy numbers of the manager
 * home: by generator, the free customers it was given to, and the monitor
 * meters. A monitor meter is never added to a customer total.
 */

type MonitorRow = {
  id: string;
  fullName: string;
  customerNumber: string;
  linkedTo: string;
  monitorKwh: number;
  linkedIncludedKwh: number;
  linkedKwhAvailable: boolean;
  monitorMatchKwh: number;
  monitorOverBudget: boolean;
};

const kwh = (value: number) => formatNumber(value, { maxDecimals: 1 });

function LossContent() {
  const params = useListParams();
  const url = `/api/manager/loss?${scopeQuery(params.month, params.region)}`;
  const { data, loading, error } = useList<ManagerLossList>(url);

  // Monitor meters come from the same list as the Monitors page, so both agree.
  const shownMonthKey = data?.monthKey ?? null;
  const shownRegion = data?.region ?? null;
  /** Undefined while loading, null when the list could not be read. */
  const [monitorRows, setMonitorRows] = useState<MonitorRow[] | null | undefined>(undefined);
  useEffect(() => {
    if (!shownMonthKey || !shownRegion) return;
    let cancelled = false;
    setMonitorRows(undefined);
    fetch(`/api/customers?month=${shownMonthKey}&region=${shownRegion}&view=monitors`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load monitors.");
        const payload = (await response.json()) as { customers?: MonitorRow[] };
        if (!cancelled) setMonitorRows(payload.customers ?? []);
      })
      .catch(() => {
        if (!cancelled) setMonitorRows(null);
      });
    return () => {
      cancelled = true;
    };
  }, [shownMonthKey, shownRegion]);

  const monitors = useMemo(
    () =>
      monitorRows
        ? [...monitorRows].sort(
            (a, b) =>
              Number(b.monitorOverBudget) - Number(a.monitorOverBudget) ||
              b.monitorKwh - a.monitorKwh ||
              a.fullName.localeCompare(b.fullName)
          )
        : monitorRows,
    [monitorRows]
  );

  useScrollToHash(Boolean(data));
  const freeRows = data?.freeCustomers ?? [];
  const { shown: shownFree, hidden: hiddenFree, showAll: showAllFree } = useFirstRows(freeRows, url);
  const label = data ? monthLabel(data.monthKey) : "";
  const energy = data?.energy;
  const regions = energy?.byRegion ?? [];
  const freeWorth =
    data && energy && data.kwhPrice !== null
      ? formatUsd(lbpToUsd(energy.freeKwh * data.kwhPrice, data.dollarRate))
      : null;
  const generatorHref = `/manager/dashboard?${scopeQuery(data?.monthKey ?? null, data?.region ?? "all")}#glance-generator`;
  const highCount = monitors ? monitors.filter((row) => row.monitorOverBudget).length : 0;

  return (
    <AppShell
      title="Loss and monitors"
      subtitle={data ? `Where the energy of ${label} went` : "Where the energy went"}
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/dashboard"
    >
      <ListBar
        idPrefix="loss"
        scope={data}
        month={params.month}
        region={params.region}
        loading={loading}
        onChange={params.set}
      />

      {error ? (
        <div className="card row-needs-change" role="alert">
          {error}
        </div>
      ) : null}

      {data && energy ? (
        <div className={loading ? "glance-body is-loading" : "glance-body"}>
          <section className="card" aria-labelledby="loss-generators">
            <h3 id="loss-generators" className="glance-card-title">
              By generator <span>{label}</span>
            </h3>
            <div className="list-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Region</th>
                    <th className="num">Produced</th>
                    <th className="num">Billed to paying customers</th>
                    <th className="num">Given free</th>
                    <th className="num">Not billed</th>
                    <th className="num">Loss</th>
                  </tr>
                </thead>
                <tbody>
                  {regions.map((region) => (
                    <tr key={region.code}>
                      <td>{region.name}</td>
                      <td className="num">
                        {region.generatorKwh === null ? (
                          <Link href={generatorHref}>Enter it</Link>
                        ) : (
                          `${kwh(region.generatorKwh)} kWh`
                        )}
                      </td>
                      <td className="num">{kwh(region.payingKwh)} kWh</td>
                      <td className="num">{kwh(region.freeKwh)} kWh</td>
                      <td className="num">
                        {region.generatorKwh === null ? (
                          <span className="muted">—</span>
                        ) : (
                          `${kwh(Math.max(0, region.generatorKwh - region.payingKwh))} kWh`
                        )}
                      </td>
                      <td className="num">
                        {region.lossPercent === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <strong>{formatNumber(region.lossPercent, { maxDecimals: 1 })}%</strong>
                        )}
                      </td>
                    </tr>
                  ))}
                  {regions.length > 1 ? (
                    <tr className="list-total">
                      <td>All regions</td>
                      <td className="num">
                        {energy.generatorKwh === null ? (
                          <span className="muted">—</span>
                        ) : (
                          `${kwh(energy.generatorKwh)} kWh`
                        )}
                      </td>
                      <td className="num">{kwh(energy.payingKwh)} kWh</td>
                      <td className="num">{kwh(energy.freeKwh)} kWh</td>
                      <td className="num">
                        {energy.generatorKwh === null ? (
                          <span className="muted">—</span>
                        ) : (
                          `${kwh(Math.max(0, energy.generatorKwh - energy.payingKwh))} kWh`
                        )}
                      </td>
                      <td className="num">
                        {energy.lossPercent === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <strong>{formatNumber(energy.lossPercent, { maxDecimals: 1 })}%</strong>
                        )}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="muted list-foot">
              Loss is what the generator produced and no paying customer was billed for, as a share of what it
              produced. It shows once the generator kWh is saved.
            </p>
          </section>

          <section className="card" id="loss-free" aria-labelledby="loss-free-title">
            <h3 id="loss-free-title" className="glance-card-title">
              Given free <span>{label}</span>
            </h3>
            <p className="list-summary">
              <strong>{plural(freeRows.length, "free customer", "free customers")}</strong> ·{" "}
              {kwh(energy.freeKwh)} kWh
              {freeWorth ? <> · worth about {freeWorth} at the month&apos;s kWh price</> : null}
            </p>
            {freeRows.length === 0 ? (
              <p className="muted glance-quiet">No free customer used energy in {label}.</p>
            ) : (
              <div className="list-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Region</th>
                      <th className="num">kWh</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownFree.map((row) => (
                      <tr key={row.customerNumber}>
                        <td>
                          {row.customerName} <span className="muted">{row.customerNumber}</span>
                        </td>
                        <td>{row.regionName}</td>
                        <td className="num">{kwh(row.kwh)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ShowAll hidden={hiddenFree} total={freeRows.length} onShowAll={showAllFree} />
          </section>

          <section className="card" id="loss-monitors" aria-labelledby="loss-monitors-title">
            <h3 id="loss-monitors-title" className="glance-card-title">
              Monitor meters <span>{label}</span>
            </h3>
            {monitors === undefined ? (
              <p className="muted glance-quiet">Loading...</p>
            ) : monitors === null ? (
              <p className="muted glance-quiet">The monitor meters could not be loaded.</p>
            ) : monitors.length === 0 ? (
              <p className="muted glance-quiet">No monitor meter.</p>
            ) : (
              <>
                <p className="list-summary">
                  <strong>{plural(monitors.length, "monitor meter", "monitor meters")}</strong> ·{" "}
                  {highCount === 0
                    ? "none reads more than its linked customers pay for"
                    : `${plural(highCount, "reads", "read")} more than the linked customers pay for`}
                </p>
                <div className="list-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Monitor</th>
                        <th>Linked to</th>
                        <th className="num">Monitor kWh</th>
                        <th className="num">Linked customers kWh</th>
                        <th className="num">Difference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monitors.map((row) => (
                        <tr key={row.id} className={row.monitorOverBudget ? "row-needs-change" : undefined}>
                          <td>
                            {row.fullName} <span className="muted">{row.customerNumber}</span>
                          </td>
                          <td>{row.linkedTo}</td>
                          <td className="num">{kwh(row.monitorKwh)}</td>
                          <td className="num">
                            {row.linkedKwhAvailable ? (
                              kwh(row.linkedIncludedKwh)
                            ) : (
                              <span className="muted">No data</span>
                            )}
                          </td>
                          <td className="num">
                            {row.linkedKwhAvailable ? (
                              `${row.monitorMatchKwh > 0 ? "+" : ""}${kwh(row.monitorMatchKwh)}`
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <p className="muted list-foot">
              A monitor meter measures a line whose energy is already on its customers&apos; own meters, so it
              is in no total above. <Link href="/manager/monitors">Open Monitors</Link> to change a link.
            </p>
          </section>
        </div>
      ) : null}
    </AppShell>
  );
}

export default function ManagerLossPage() {
  return (
    <Suspense fallback={<div className="card">Loading...</div>}>
      <LossContent />
    </Suspense>
  );
}
