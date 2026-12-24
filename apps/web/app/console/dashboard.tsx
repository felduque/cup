"use client";

import {numberValue} from "../lib/format";
import {Card, EmptyState, ErrorState, Icon, LoadingState, Notice, PageHeader, statusTone} from "../lib/ui";
import {useApp} from "./context";
import {OperationalPanels} from "./monitoring";
import {FilterBar, IncidentTable, MetricGrid, RunTable, TrendChart} from "./shared";

export function DashboardView() {
  const {t, overview, dataState, dataError, refreshData, canWrite} = useApp();

  if (!overview && (dataState === "loading" || dataState === "idle")) {
    return (
      <div className="view">
        <PageHeader title={t("dashboard.title")} description={t("dashboard.subtitle")} />
        <LoadingState label={t("dashboard.loading")} rows={6} />
      </div>
    );
  }

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("dashboard.title")} description={t("dashboard.subtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  if (!overview) {
    return <LoadingState label={t("dashboard.loading")} />;
  }

  const {metrics, stores, journeys, runs, incidents} = overview;
  const measured = numberValue(metrics.total) ?? 0;

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.observe")}
        title={t("dashboard.title")}
        description={t("dashboard.subtitle")}
        actions={
          <button type="button" className="btn btn-secondary" onClick={refreshData}>
            <Icon name="refresh" />
            {t("common.refresh")}
          </button>
        }
      />
      <FilterBar />
      {dataState === "loading" ? (
        <div className="refresh-bar" role="status">
          <span className="spinner" aria-hidden="true" />
          {t("common.loading")}
        </div>
      ) : null}
      {dataState === "error" && dataError ? (
        <Notice tone="bad" title={t(dataError.key)}>
          {dataError.detail ?? t("error.retryHint")}
        </Notice>
      ) : null}

      {stores.length === 0 ? (
        <Card>
          <EmptyState
            title={t("dashboard.emptyTitle")}
            description={t("dashboard.emptyBody")}
            actions={
              canWrite ? (
                <>
                  <a className="btn btn-primary" href="#/stores/new">
                    <Icon name="plus" />
                    {t("dashboard.addStore")}
                  </a>
                  <a className="btn btn-secondary" href="#/journeys/new">
                    {t("dashboard.createJourney")}
                  </a>
                </>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          <MetricGrid metrics={metrics} />
          <p className="metric-note">{t("dashboard.measuredNote")}</p>
          <OperationalPanels />
          <div className="split-grid split-grid-wide">
            <TrendChart series={metrics.series} />
            <Card title={t("dashboard.worst")} description={t("dashboard.worstHint")}>
              {metrics.worst.length === 0 ? (
                <EmptyState compact title={t("dashboard.noWorst")} />
              ) : (
                <ul className="rank-list">
                  {metrics.worst.map((item) => {
                    const journey = journeys.find((entry) => entry.name === item.name);
                    const failed = numberValue(item.failed) ?? 0;
                    return (
                      <li key={item.name}>
                        <div className="rank-head">
                          {journey ? (
                            <a className="row-link" href={`#/journeys/${encodeURIComponent(journey.id)}`}>
                              {item.name}
                            </a>
                          ) : (
                            <span>{item.name}</span>
                          )}
                          <span className="rank-value">
                            {failed} {t("dashboard.failed").toLowerCase()}
                          </span>
                        </div>
                        <div className="rank-track" aria-hidden="true">
                          <span
                            className={`rank-fill rank-${statusTone("FAILED")}`}
                            style={{width: `${Math.max(4, Math.min(100, failed * 10))}%`}}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>
          <div className="split-grid">
            <Card
              title={t("dashboard.recentRuns")}
              actions={
                <a className="btn btn-ghost btn-small" href="#/runs">
                  {t("common.view")}
                  <Icon name="arrowRight" />
                </a>
              }
            >
              <RunTable runs={runs.slice(0, 8)} compact />
            </Card>
            <Card
              title={t("dashboard.recentIncidents")}
              actions={
                <a className="btn btn-ghost btn-small" href="#/incidents">
                  {t("common.view")}
                  <Icon name="arrowRight" />
                </a>
              }
            >
              <IncidentTable incidents={incidents.slice(0, 6)} />
            </Card>
          </div>
          {measured === 0 ? (
            <Notice tone="info" title={t("dashboard.emptyTitle")}>
              {t("dashboard.emptyBody")}
            </Notice>
          ) : null}
        </>
      )}
    </div>
  );
}
