"use client";

import type {
  Consumption,
  DimensionGroup,
  Monitoring,
  MonitoringIndicator,
} from "../lib/api";
import {
  formatBytes,
  formatDuration,
  formatNumber,
  formatPercent,
  numberValue,
} from "../lib/format";
import type {MessageKey} from "../lib/i18n";
import {Badge, Card, EmptyState, Notice, Stat} from "../lib/ui";
import {useApp} from "./context";
import {kindLabel} from "./shared";

const LABELS: Record<string, MessageKey> = {
  coverage: "monitoring.indicatorCoverage",
  lag_p95: "monitoring.indicatorLag",
  queue_depth: "monitoring.indicatorQueue",
  infrastructure: "monitoring.indicatorInfrastructure",
  expired_leases: "monitoring.indicatorLeases",
  MISSED: "monitoring.reasonMISSED",
  QUOTA_EXCEEDED: "monitoring.reasonQUOTA_EXCEEDED",
  CAPACITY_EXCEEDED: "monitoring.reasonCAPACITY_EXCEEDED",
  OVERLAP: "monitoring.reasonOVERLAP",
  INVALID_CONFIGURATION: "monitoring.reasonINVALID_CONFIGURATION",
  MAINTENANCE: "monitoring.reasonMAINTENANCE",
  VERIFICATION_EXPIRED: "monitoring.reasonVERIFICATION_EXPIRED",
  SKIPPED: "monitoring.reasonSKIPPED",
};

function IndicatorRow({entry}: {entry: MonitoringIndicator}) {
  const {t, tag} = useApp();
  const value =
    entry.key === "lag_p95"
      ? formatDuration(entry.value)
      : entry.key === "coverage" || entry.key === "infrastructure"
        ? formatPercent(entry.value, tag)
        : formatNumber(entry.value, tag);
  const threshold =
    entry.key === "lag_p95"
      ? formatDuration(entry.threshold)
      : entry.key === "coverage" || entry.key === "infrastructure"
        ? formatPercent(entry.threshold, tag)
        : formatNumber(entry.threshold, tag);
  return (
    <div>
      <dt>{t(LABELS[entry.key] ?? "monitoring.indicators")}</dt>
      <dd>
        {entry.value === null ? "—" : value}{" "}
        <Badge
          tone={entry.ok === null ? "neutral" : entry.ok ? "ok" : "warn"}
        >
          {entry.ok === null
            ? t("common.noData")
            : entry.ok
              ? t("monitoring.indicatorOk")
              : t("monitoring.indicatorBreach")}
        </Badge>
        <span className="row-sub">
          {t("monitoring.threshold")}: {threshold}
        </span>
      </dd>
    </div>
  );
}

function GroupTable({rows}: {rows: DimensionGroup[]}) {
  const {t, tag} = useApp();
  if (rows.length === 0)
    return <EmptyState compact title={t("monitoring.noRuns")} />;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{t("common.name")}</th>
            <th scope="col">{t("monitoring.dimRuns")}</th>
            <th scope="col">{t("monitoring.dimConsumed")}</th>
            <th scope="col">{t("monitoring.dimReserved")}</th>
            <th scope="col">{t("monitoring.dimDuration")}</th>
            <th scope="col">{t("monitoring.dimSteps")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 5).map((row) => (
            <tr key={row.id}>
              <td>{row.name}</td>
              <td>{formatNumber(row.runs, tag)}</td>
              <td className="nowrap">{formatDuration(row.consumed_ms)}</td>
              <td className="nowrap">{formatDuration(row.reserved_ms)}</td>
              <td className="nowrap">{formatDuration(row.duration_ms)}</td>
              <td>{formatNumber(row.steps, tag)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConsumptionCard({data}: {data: Consumption}) {
  const {t, tag} = useApp();
  const {rates} = data;
  const cost =
    data.estimated.cost === null
      ? t("monitoring.rateUnset")
      : `${data.estimated.cost.toFixed(2)} ${rates.currency}`;
  return (
    <Card
      title={t("monitoring.consumption")}
      description={t("monitoring.consumptionHint", {hours: data.period_hours})}
    >
      {data.warning ? (
        <Notice tone="warn" title={t("monitoring.budgetWarning")}>
          {t("monitoring.budgetWarningBody")}
        </Notice>
      ) : null}
      <dl className="detail-list">
        <div>
          <dt>{t("monitoring.timeBudget")}</dt>
          <dd>
            {formatDuration(data.ms.used)} / {formatDuration(data.ms.limit)}
          </dd>
        </div>
        <div>
          <dt>{t("monitoring.reserved")}</dt>
          <dd>{formatDuration(data.ms.reserved)}</dd>
        </div>
        <div>
          <dt>{t("monitoring.available")}</dt>
          <dd>{formatDuration(data.ms.available)}</dd>
        </div>
        <div>
          <dt>{t("monitoring.runBudget")}</dt>
          <dd>
            {formatNumber(data.runs.used, tag)} /{" "}
            {formatNumber(data.runs.limit, tag)}
          </dd>
        </div>
        <div>
          <dt>{t("monitoring.forecastTime")}</dt>
          <dd>
            {formatDuration(data.forecast.estimated_ms)} (
            {formatNumber(data.forecast.runs, tag)})
          </dd>
        </div>
        <div>
          <dt>{t("monitoring.rates")}</dt>
          <dd>
            {rates.per_run === null
              ? t("monitoring.rateUnset")
              : `${rates.per_run} ${rates.currency}/${t("monitoring.dimRuns").toLowerCase()}`}
            {rates.per_thousand === null
              ? ""
              : ` · ${rates.per_thousand} ${rates.currency}/1000 ${t("monitoring.dimRuns").toLowerCase()}`}
          </dd>
        </div>
        <div>
          <dt>{t("monitoring.estimatedCost")}</dt>
          <dd>{cost}</dd>
        </div>
      </dl>
      <p className="hint">{t("monitoring.notInvoiced")}</p>
      <p>{t("monitoring.actual")}: {formatDuration(data.actual.browser_ms)}</p>
    </Card>
  );
}

export function OperationalPanels() {
  const {t, tag, overview} = useApp();
  if (!overview) return null;
  const monitoring: Monitoring = overview.monitoring;
  const {lag, queue, omissions, reliability, reservations, dimensions} =
    monitoring;
  const percent = (value: number | null) =>
    value === null ? t("common.noData") : formatPercent(value, tag);
  const reasons = omissions.reasons.slice(0, 4);
  return (
    <>
      <div className="split-grid">
        <Card
          title={t("monitoring.title")}
          description={t("monitoring.subtitle")}
        >
          <section className="stat-grid">
            <Stat
              label={t("monitoring.lag")}
              value={formatDuration(lag.p95)}
              hint={t("monitoring.lagHint")}
              tone={lag.samples ? "info" : "neutral"}
              meta={
                <span className="stat-detail">
                  {t("monitoring.p50")} {formatDuration(lag.p50)} · P99{" "}
                  {formatDuration(lag.p99)}
                </span>
              }
            />
            <Stat
              label={t("monitoring.queueDepth")}
              value={formatNumber(queue.depth, tag)}
              hint={t("monitoring.oldestPending")}
              tone={numberValue(queue.depth) ? "warn" : "ok"}
              meta={
                <span className="stat-detail">
                  {formatDuration(queue.oldest_ms)}
                </span>
              }
            />
            <Stat
              label={t("monitoring.claims")}
              value={formatNumber(queue.claims, tag)}
              hint={`${formatNumber(queue.claimed_per_hour, tag)} ${t("monitoring.claimedPerHour").toLowerCase()}`}
              meta={
                <span className="stat-detail">
                  {t("monitoring.claimTime")}{" "}
                  {formatDuration(queue.claim_ms.p50)}
                </span>
              }
            />
            <Stat
              label={t("monitoring.leases")}
              value={formatNumber(monitoring.leases.expired, tag)}
              tone={numberValue(monitoring.leases.expired) ? "bad" : "ok"}
            />
            <Stat
              label={t("monitoring.missed")}
              value={formatNumber(omissions.missed, tag)}
              hint={`${t("monitoring.invalidConfiguration")}: ${formatNumber(omissions.invalid_configuration, tag)}`}
              tone={numberValue(omissions.missed) ? "warn" : "ok"}
              meta={
                <span className="stat-detail">
                  {t("monitoring.denied")} {formatNumber(omissions.denied, tag)}
                </span>
              }
            />
            <Stat
              label={t("monitoring.internal")}
              value={percent(reliability.internal)}
              hint={t("monitoring.internalHint")}
              tone={
                reliability.internal === null
                  ? "neutral"
                  : reliability.internal >= 99
                    ? "ok"
                    : "warn"
              }
              meta={
                <span className="stat-detail">
                  {t("monitoring.site")} {percent(reliability.site)}
                </span>
              }
            />
          </section>
          <dl className="detail-list" aria-label={t("monitoring.indicators")}>
            {monitoring.indicators.map((entry) => (
              <IndicatorRow key={entry.key} entry={entry} />
            ))}
          </dl>
          <p className="metric-note">{t("monitoring.indicatorNote")}</p>
          {reasons.length === 0 ? (
            <p className="hint">{t("monitoring.noReasons")}</p>
          ) : (
            <dl className="detail-list" aria-label={t("monitoring.reasons")}>
              {reasons.map((reason) => (
                <div key={reason.reason}>
                  <dt>{t(LABELS[reason.reason] ?? "monitoring.reasons")}</dt>
                  <dd>
                    {formatNumber(reason.slots, tag)} ·{" "}
                    {formatNumber(reason.occurrences, tag)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <p className="hint">
            {t("monitoring.pendingReservations")}:{" "}
            {formatNumber(reservations.pending, tag)} ·{" "}
            {t("monitoring.reservedTime")}:{" "}
            {formatDuration(reservations.reserved_ms)} ·{" "}
            {t("monitoring.consumedTime")}:{" "}
            {formatDuration(reservations.consumed_ms)}
          </p>
        </Card>
        <ConsumptionCard data={overview.consumption} />
      </div>
      <Card title={t("monitor.balance")} description={t("monitoring.networkScope", {hours: overview.consumption.period_hours})}>
        <div className="split-grid">
          {(["HTTP","API"] as const).map(engine=>{
            const balance=overview.consumption.network[engine];
            return <div key={engine}><strong>{engine}</strong>
              <p>{t("monitor.used")}: {formatNumber(balance.used,tag)} / {formatNumber(balance.limit,tag)}</p>
              <p>{t("monitor.reserved")}: {balance.reserved} · {t("monitor.available")}: {balance.available}</p>
            </div>;
          })}
        </div>
      </Card>
      {dimensions.engines.length > 0 ? (
      <Card title={t("monitor.engine")} description={t("monitoring.engineScope")}>
        <div className="table-wrap"><table>
          <thead><tr>{[t("monitor.engine"),t("nav.runs"),"P95","HTTP","API",t("monitor.launches"),t("monitor.transfer")].map(head=><th key={head} scope="col">{head}</th>)}</tr></thead>
          <tbody>{dimensions.engines.map(group=><tr key={group.engine}>
            <th scope="row">{group.engine}</th><td>{group.runs}</td><td>{formatDuration(group.p95_ms)}</td>
            <td>{group.http_requests}</td><td>{group.api_requests}</td><td>{group.browser_launches}</td><td>{formatBytes(group.transfer_bytes)}</td>
          </tr>)}</tbody>
        </table></div>
      </Card>) : null}
      <Card title={t("monitoring.dimensions")}>
        <GroupTable rows={dimensions.journeys} />
        {dimensions.runs.length > 0 ? <details className="data-table">
          <summary>{t("monitoring.perRun")}</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t("common.kind")}</th>
                  <th scope="col">{t("monitoring.dimEngine")}</th>
                  <th scope="col">{t("monitoring.dimConsumed")}</th>
                  <th scope="col">{t("monitoring.dimReserved")}</th>
                  <th scope="col">{t("monitoring.dimAttempts")}</th>
                  <th scope="col">{t("monitoring.dimBytes")}</th>
                </tr>
              </thead>
              <tbody>
                {dimensions.runs.slice(0, 5).map((row) => (
                  <tr key={row.id}>
                    <td>{kindLabel(row.kind, t)}</td>
                    <td>{row.engine === "BROWSER" ? `${row.browser} · ${row.engine}` : row.engine}</td>
                    <td className="nowrap">
                      {formatDuration(row.consumed_ms)}
                    </td>
                    <td className="nowrap">
                      {formatDuration(row.reserved_ms)}
                    </td>
                    <td>{formatNumber(row.attempts, tag)}</td>
                    <td>{formatBytes(row.bytes, tag)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details> : null}
      </Card>
    </>
  );
}
