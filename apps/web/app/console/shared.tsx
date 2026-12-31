"use client";

import type {Incident, MetricSeriesPoint, Metrics, Run} from "../lib/api";
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  formatPercent,
  formatNumber,
  numberValue,
  titleCase,
} from "../lib/format";
import {Badge, EmptyState, Icon, Stat, StatusBadge, statusTone} from "../lib/ui";
import {statusLabel, useApp} from "./context";
import {engines} from "../lib/monitor-editor";

const STATUS_OPTIONS = [
  "",
  "PASSED",
  "FAILED",
  "TIMED_OUT",
  "INFRA_ERROR",
  "CANCELLED",
  "QUEUED",
  "RUNNING",
] as const;

export function FilterBar({showRunStatus = true}: {showRunStatus?: boolean}) {
  const {t, overview, filters, setFilters, resetFilters} = useApp();
  const stores = overview?.stores ?? [];
  const journeys = (overview?.journeys ?? []).filter(
    (journey) => !filters.store || journey.store_id === filters.store,
  );

  return (
    <section className="filter-bar" aria-label={t("dashboard.filters")}>
      <div className="filter-field">
        <label htmlFor="filter-days">{t("dashboard.days")}</label>
        <select
          id="filter-days"
          value={filters.days}
          onChange={(event) =>
            setFilters({days: Number(event.target.value) as 1 | 7 | 30})
          }
        >
          <option value={1}>{t("dashboard.range1")}</option>
          <option value={7}>{t("dashboard.range7")}</option>
          <option value={30}>{t("dashboard.range30")}</option>
        </select>
      </div>
      <div className="filter-field">
        <label htmlFor="filter-store">{t("common.store")}</label>
        <select
          id="filter-store"
          value={filters.store}
          onChange={(event) => setFilters({store: event.target.value, journey: ""})}
        >
          <option value="">{t("dashboard.allStores")}</option>
          {stores.map((store) => (
            <option key={store.id} value={store.id}>
              {store.name}
            </option>
          ))}
        </select>
      </div>
      <div className="filter-field">
        <label htmlFor="filter-journey">{t("common.journey")}</label>
        <select
          id="filter-journey"
          value={filters.journey}
          onChange={(event) => setFilters({journey: event.target.value})}
        >
          <option value="">{t("dashboard.allJourneys")}</option>
          {journeys.map((journey) => (
            <option key={journey.id} value={journey.id}>
              {journey.name}
            </option>
          ))}
        </select>
      </div>
      {showRunStatus ? <div className="filter-field">
        <label htmlFor="filter-status">{t("dashboard.runStatus")}</label>
        <select
          id="filter-status"
          value={filters.status}
          onChange={(event) => setFilters({status: event.target.value})}
        >
          {STATUS_OPTIONS.map((status) => (
            <option key={status || "all"} value={status}>
              {status ? statusLabel(status, t) : t("dashboard.allStatuses")}
            </option>
          ))}
        </select>
      </div> : null}
      <div className="filter-field">
        <label htmlFor="filter-engine">{t("monitor.engine")}</label>
        <select id="filter-engine" value={filters.engine??""} onChange={e=>setFilters({engine:e.target.value})}>
          <option value="">{t("common.all")}</option>
          {engines.map(engine=><option key={engine}>{engine}</option>)}
        </select>
      </div>
      <div className="filter-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={resetFilters}>
          <Icon name="x" />
          {t("dashboard.resetFilters")}
        </button>
      </div>
    </section>
  );
}

function storeName(id: string, t: ReturnType<typeof useApp>["t"], stores: {id: string; name: string}[]) {
  return stores.find((store) => store.id === id)?.name ?? t("common.unknown");
}

function journeyName(
  id: string,
  t: ReturnType<typeof useApp>["t"],
  journeys: {id: string; name: string}[],
) {
  return journeys.find((journey) => journey.id === id)?.name ?? t("common.unknown");
}

export function RunTable({runs, compact = false}: {runs: Run[]; compact?: boolean}) {
  const {t, tag, overview} = useApp();
  const stores = overview?.stores ?? [];
  const journeys = overview?.journeys ?? [];
  if (runs.length === 0) {
    return (
      <EmptyState
        compact
        title={t("dashboard.filteredEmpty")}
        description={t("runs.emptyBody")}
      />
    );
  }
  return (
    <div className="table-wrap">
      <table>
        <caption className="visually-hidden">{t("runs.history")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("common.status")}</th>
            <th scope="col">{t("common.journey")}</th>
            {compact ? null : <th scope="col">{t("common.store")}</th>}
            <th scope="col">{t("runs.queuedAt")}</th>
            <th scope="col">{t("runs.duration")}</th>
            {compact ? null : <th scope="col">{t("runs.attempts")}</th>}
            {compact ? null : <th scope="col">{t("runs.error")}</th>}
            <th scope="col">
              <span className="visually-hidden">{t("common.actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td>
                <StatusBadge status={run.status} label={statusLabel(run.status, t)} />
              </td>
              <td>
                <a className="row-link" href={`#/runs/${encodeURIComponent(run.id)}`}>
                  {journeyName(run.journey_id, t, journeys)}
                </a>
                <span className="row-sub">{run.engine} · {kindLabel(run.kind, t)} · {t("journeys.revision", {revision: run.revision})}</span>
              </td>
              {compact ? null : <td>{storeName(run.store_id, t, stores)}</td>}
              <td className="nowrap">{formatDateTime(run.queued_at, tag)}</td>
              <td className="nowrap">{formatDuration(run.duration_ms)}</td>
              {compact ? null : <td>{formatNumber(run.attempts)}</td>}
              {compact ? null : (
                <td className="error-cell" title={run.error ?? run.message ?? ""}>
                  {run.error ?? run.message ?? "—"}
                </td>
              )}
              <td className="table-action">
                <a
                  className="btn btn-ghost btn-small"
                  href={`#/runs/${encodeURIComponent(run.id)}`}
                  aria-label={`${t("common.view")} ${t("runs.detailTitle")}`}
                >
                  <Icon name="arrowRight" />
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function IncidentTable({incidents}: {incidents: Incident[]}) {
  const {t, tag, overview} = useApp();
  if (incidents.length === 0) {
    return <EmptyState compact title={t("incidents.emptyTitle")} description={t("dashboard.noIncidents")} />;
  }
  return (
    <div className="table-wrap">
      <table>
        <caption className="visually-hidden">{t("incidents.history")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("common.status")}</th>
            <th scope="col">{t("common.journey")}</th>
            <th scope="col">{t("incidents.lifetime")}</th>
            <th scope="col">{t("incidents.lastSeen")}</th>
            <th scope="col">{t("incidents.acked")}</th>
            <th scope="col">
              <span className="visually-hidden">{t("common.actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {incidents.map((incident) => (
            <tr key={incident.id}>
              <td>
                <StatusBadge
                  status={incident.status}
                  label={statusLabel(incident.status, t)}
                />
              </td>
              <td>
                <a className="row-link" href={`#/incidents/${encodeURIComponent(incident.id)}`}>
                  {journeyName(incident.journey_id, t, overview?.journeys ?? [])}
                </a>
                <span className="row-sub">
                  {storeName(incident.store_id, t, overview?.stores ?? [])}
                </span>
              </td>
              <td>{formatNumber(incident.occurrences)}</td>
              <td className="nowrap">{formatDateTime(incident.last_at, tag)}</td>
              <td>
                {incident.ack_at ? (
                  <Badge tone="info">{t("incidents.acked")}</Badge>
                ) : (
                  <Badge tone="warn">{t("incidents.unacked")}</Badge>
                )}
              </td>
              <td className="table-action">
                <a
                  className="btn btn-ghost btn-small"
                  href={`#/incidents/${encodeURIComponent(incident.id)}`}
                  aria-label={`${t("common.view")} ${t("incidents.detailTitle")}`}
                >
                  <Icon name="arrowRight" />
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function toneForPercent(value: number | null) {
  if (value === null) return "neutral" as const;
  if (value >= 99) return "ok" as const;
  if (value >= 95) return "warn" as const;
  return "bad" as const;
}

export function MetricGrid({metrics}: {metrics: Metrics}) {
  const {t, tag} = useApp();
  const percent = (value: number | string | null) => {
    const parsed = numberValue(value);
    return parsed === null ? t("common.noData") : formatPercent(parsed, tag);
  };
  const success = numberValue(metrics.success);
  const availability = numberValue(metrics.availability);
  const coverage = numberValue(metrics.coverage);

  return (
    <section className="stat-grid" aria-label={t("dashboard.title")}>
      <Stat
        label={t("dashboard.metricSuccess")}
        value={percent(metrics.success)}
        hint={t("dashboard.successHint")}
        tone={toneForPercent(success)}
      />
      <Stat
        label={t("dashboard.availability")}
        value={percent(metrics.availability)}
        hint={t("dashboard.availabilityHint")}
        tone={toneForPercent(availability)}
      />
      <Stat
        label={t("dashboard.coverage")}
        value={percent(metrics.coverage)}
        hint={t("dashboard.coverageHint")}
        tone={coverage === null ? "neutral" : "info"}
      />
      <Stat
        label={t("dashboard.average")}
        value={formatDuration(metrics.average)}
        hint={t("dashboard.p95")}
        meta={<span className="stat-detail">{formatDuration(metrics.p95)}</span>}
      />
      <Stat
        label={t("dashboard.totalRuns")}
        value={formatNumber(metrics.measured, tag)}
        hint={t("dashboard.measuredNote")}
      />
      <Stat
        label={t("dashboard.activeStores")}
        value={formatNumber(metrics.active_stores, tag)}
        hint={`${formatNumber(metrics.active_journeys, tag)} ${t("dashboard.activeJourneys").toLowerCase()}`}
      />
      <Stat
        label={t("dashboard.openIncidents")}
        value={formatNumber(metrics.open_incidents, tag)}
        hint={t("dashboard.openHint")}
        tone={numberValue(metrics.open_incidents) ? "bad" : "ok"}
      />
      <Stat
        label={t("dashboard.browserSeconds")}
        value={formatNumber(metrics.browser_seconds, tag)}
        hint={t("dashboard.queueTime")}
        meta={<span className="stat-detail">{formatDuration(metrics.queue_ms)}</span>}
      />
      <Stat
        label={t("dashboard.retries")}
        value={formatNumber(metrics.retries, tag)}
        hint={t("dashboard.captures")}
        meta={
          <span className="stat-detail">
            {formatNumber(metrics.captures, tag)} · {formatBytes(metrics.bytes, tag)}
          </span>
        }
      />
    </section>
  );
}

function pointNumber(point: MetricSeriesPoint, key: "total" | "failed"): number {
  return numberValue(point[key]) ?? 0;
}

export function TrendChart({series}: {series: MetricSeriesPoint[]}) {
  const {t, tag, filters} = useApp();
  // UTC bucket starts are not local event timestamps.
  const timestamp = new Intl.DateTimeFormat(tag, {
    timeZone: "UTC", dateStyle: "medium", timeStyle: "short",
  });
  const axis = new Intl.DateTimeFormat(tag, {
    timeZone: "UTC", ...(filters.days === 1
      ? {hour: "2-digit", minute: "2-digit", hourCycle: "h23"}
      : {month: "short", day: "numeric"}),
  });
  const ordered = [...series].sort(
    (left, right) => new Date(left.at).getTime() - new Date(right.at).getTime(),
  );
  const width = 760;
  const height = 250;
  const pad = {top: 18, right: 16, bottom: 38, left: 44};
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const max = Math.max(1, ...ordered.map((point) => pointNumber(point, "total")));
  const slot = plotWidth / Math.max(1, ordered.length);
  const barWidth = Math.max(2, Math.min(26, slot * 0.62));
  const labelIndices = new Set<number>(
    ordered.length === 0
      ? []
      : ordered.length === 1
        ? [0]
        : [0, Math.floor((ordered.length - 1) / 2), ordered.length - 1],
  );
  const grid = [0, 0.25, 0.5, 0.75, 1];

  if (ordered.length === 0) {
    return <EmptyState compact title={t("dashboard.noSeries")} />;
  }

  return (
    <figure className="chart">
      <figcaption>
        <div>
          <h2>{t("dashboard.trend")}</h2>
          <p>{t("dashboard.trendHint")}</p>
        </div>
        <div className="legend" aria-hidden="true">
          <span className="legend-item">
            <span className="legend-swatch chart-swatch-total" />
            {t("dashboard.total")}
          </span>
          <span className="legend-item">
            <span className="legend-swatch chart-swatch-failed" />
            {t("dashboard.failed")}
          </span>
        </div>
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${t("dashboard.trend")}. ${t("dashboard.trendHint")}`}
        className="trend-chart"
      >
        {grid.map((ratio) => {
          const y = pad.top + plotHeight - plotHeight * ratio;
          return (
            <g key={ratio}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                className="chart-grid"
              />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" className="chart-axis">
                {Math.round(max * ratio)}
              </text>
            </g>
          );
        })}
        {ordered.map((point, index) => {
          const total = pointNumber(point, "total");
          const failed = pointNumber(point, "failed");
          const x = pad.left + slot * index + (slot - barWidth) / 2;
          const totalHeight = (total / max) * plotHeight;
          const failedHeight = (failed / max) * plotHeight;
          return (
            <g key={point.at}>
              <title>
                {`${timestamp.format(new Date(point.at))} UTC · ${t("dashboard.total")}: ${total} · ${t(
                  "dashboard.failed",
                )}: ${failed}`}
              </title>
              <rect
                x={x}
                y={pad.top + plotHeight - totalHeight}
                width={barWidth}
                height={Math.max(totalHeight, total > 0 ? 2 : 0)}
                rx="3"
                className="chart-total"
              />
              {failed > 0 ? (
                <rect
                  x={x}
                  y={pad.top + plotHeight - failedHeight}
                  width={barWidth}
                  height={Math.max(failedHeight, 2)}
                  rx="3"
                  className="chart-failed"
                />
              ) : null}
              {labelIndices.has(index) ? (
                <text
                  x={x + barWidth / 2}
                  y={height - 12}
                  textAnchor="middle"
                  className="chart-axis"
                >
                  {axis.format(new Date(point.at))}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <details className="data-table">
        <summary>{t("dashboard.trendTable")}</summary>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("dashboard.date")}</th>
                <th scope="col">{t("dashboard.total")}</th>
                <th scope="col">{t("dashboard.failed")}</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((point) => (
                <tr key={point.at}>
                  <td>{timestamp.format(new Date(point.at))} UTC</td>
                  <td>{formatNumber(point.total, tag)}</td>
                  <td>{formatNumber(point.failed, tag)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

export function kindLabel(kind: string, t: ReturnType<typeof useApp>["t"]) {
  switch (kind.toUpperCase()) {
    case "SCHEDULED": return t("runs.kindScheduled");
    case "MANUAL": return t("runs.kindManual");
    case "RETRY": return t("runs.kindRetry");
    case "DERIVED": return t("runs.kindDerived");
    case "PREVIEW": return t("runs.kindPreview");
    default: return titleCase(kind);
  }
}

export function KindBadge({kind, t}: {kind: string; t: ReturnType<typeof useApp>["t"]}) {
  return <Badge tone="info">{kindLabel(kind, t)}</Badge>;
}

export function stepOutcomeLabel(
  status: string,
  t: ReturnType<typeof useApp>["t"],
): string {
  const upper = status.toUpperCase();
  if (upper === "PASSED" || upper === "SUCCESS") return t("runs.stepPassed");
  if (upper === "FAILED" || upper === "ERROR") return t("runs.stepFailed");
  if (upper === "SKIPPED") return t("runs.stepSkipped");
  const label = statusLabel(upper, t);
  return label === upper ? titleCase(status) : label;
}

export function StatusPill({status}: {status: string}) {
  const {t} = useApp();
  return (
    <span className={`status-pill status-${statusTone(status)}`}>
      {statusLabel(status, t)}
    </span>
  );
}
