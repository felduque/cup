"use client";

import {useEffect, useState} from "react";
import {
  acknowledgeIncident,
  ApiError,
  incidentDetail as fetchIncidentDetail,
  type IncidentDetail,
} from "../lib/api";
import {formatDateTime, formatNumber, titleCase} from "../lib/format";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  LoadingState,
  Notice,
  PageHeader,
  StatusBadge,
} from "../lib/ui";
import {FilterBar, IncidentTable} from "./shared";
import {statusLabel, useApp} from "./context";

export function IncidentsView() {
  const {t, overview, dataState, dataError, refreshData} = useApp();
  const [view, setView] = useState<"all" | "open" | "resolved">("all");

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("incidents.title")} description={t("incidents.subtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const incidents = overview?.incidents ?? [];
  const visible = incidents.filter((incident) => {
    if (view === "open") return incident.status === "OPEN" || incident.status === "RECOVERING";
    if (view === "resolved") return incident.status === "RESOLVED";
    return true;
  });

  if (!overview) {
    return (
      <div className="view">
        <PageHeader title={t("incidents.title")} description={t("incidents.subtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.observe")}
        title={t("incidents.title")}
        description={t("incidents.subtitle")}
        actions={
          <button type="button" className="btn btn-secondary" onClick={refreshData}>
            <Icon name="refresh" />
            {t("common.refresh")}
          </button>
        }
      />
      <FilterBar showRunStatus={false} />
      <div className="filter-bar">
        <div className="filter-field">
          <label htmlFor="incident-view">{t("common.filter")}</label>
          <select
            id="incident-view"
            value={view}
            onChange={(event) => setView(event.target.value as "all" | "open" | "resolved")}
          >
            <option value="all">{t("incidents.filterAll")}</option>
            <option value="open">{t("incidents.filterOpen")}</option>
            <option value="resolved">{t("incidents.filterResolved")}</option>
          </select>
        </div>
        <p className="list-meta">
          {t("incidents.openCount", {
            count: overview.metrics.open_incidents,
          })}
        </p>
      </div>
      <Card>
        {visible.length === 0 ? (
          <EmptyState
            title={t("incidents.emptyTitle")}
            description={t("incidents.emptyBody")}
          />
        ) : (
          <IncidentTable incidents={visible} />
        )}
      </Card>
    </div>
  );
}

export function IncidentDetailView({incidentId}: {incidentId: string}) {
  const {t, tag, overview, workspaceId, canWrite, dataState, dataError} = useApp();
  const [detail, setDetail] = useState<IncidentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [acking, setAcking] = useState(false);
  const [ackMessage, setAckMessage] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset local state when the targeted incident changes
  useEffect(() => {
    setDetail(null);
    setError(null);
  }, [incidentId, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is an explicit refetch trigger
  useEffect(() => {
    if (!workspaceId) {
      setLoading(false);
      setError(t("error.workspaceRequired"));
      return;
    }
    let active = true;
    setLoading(true);
    fetchIncidentDetail(workspaceId, incidentId)
      .then((data) => {
        if (!active) return;
        setDetail(data);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(
          caught instanceof ApiError && caught.status === 401
            ? t("error.sessionExpired")
            : caught instanceof Error
              ? caught.message
              : t("error.loadFailed"),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspaceId, incidentId, reload, t]);

  async function acknowledge() {
    if (!workspaceId || !detail) return;
    setAcking(true);
    setAckMessage(null);
    try {
      await acknowledgeIncident(workspaceId, detail.incident.id);
      setAckMessage(t("incidents.ackedMessage"));
      setReload((value) => value + 1);
    } catch (caught) {
      setAckMessage(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setAcking(false);
    }
  }

  if (loading && !detail) {
    return (
      <div className="view">
        <PageHeader title={t("incidents.detailTitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="view">
        <PageHeader title={t("incidents.detailTitle")} />
        <ErrorState
          title={t("incidents.notFound")}
          message={error ?? (dataError ? t(dataError.key) : dataState === "loading" ? t("common.loading") : undefined)}
          onRetry={() => setReload((value) => value + 1)}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const incident = detail.incident;
  const journey = overview?.journeys.find((item) => item.id === incident.journey_id);
  const store = overview?.stores.find((item) => item.id === incident.store_id);
  const events = [...detail.events].sort(
    (left, right) => new Date(right.at).getTime() - new Date(left.at).getTime(),
  );

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.incidents")}
        title={t("incidents.detailTitle")}
        description={`${journey?.name ?? incident.journey_id} · ${store?.name ?? incident.store_id}`}
        actions={
          <>
            <a className="btn btn-ghost" href="#/incidents">
              <Icon name="chevronLeft" />
              {t("common.back")}
            </a>
            {!incident.ack_at && canWrite ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={acknowledge}
                disabled={acking}
              >
                <Icon name="check" />
                {acking ? t("incidents.acking") : t("incidents.ack")}
              </button>
            ) : null}
          </>
        }
      />
      <div className="tag-row">
        <StatusBadge status={incident.status} label={statusLabel(incident.status, t)} />
        <Badge tone={incident.ack_at ? "info" : "warn"}>
          {incident.ack_at ? t("incidents.acked") : t("incidents.unacked")}
        </Badge>
        <Badge tone="neutral">
          {t("incidents.occurrences", {count: formatNumber(incident.occurrences, tag)})}
        </Badge>
      </div>
      {ackMessage ? <Notice tone="ok">{ackMessage}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {incident.error ? (
        <Notice tone="bad" title={t("incidents.error")}>
          {[titleCase(incident.error), incident.step_id ? `${t("incidents.step")}: ${incident.step_id}` : null]
            .filter(Boolean)
            .join(" · ")}
        </Notice>
      ) : null}

      <div className="split-grid">
        <Card title={t("incidents.detailTitle")}>
          <dl className="detail-list">
            <div>
              <dt>{t("incidents.firstSeen")}</dt>
              <dd>{formatDateTime(incident.first_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("incidents.lastSeen")}</dt>
              <dd>{formatDateTime(incident.last_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("incidents.resolvedAt")}</dt>
              <dd>{formatDateTime(incident.resolved_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("incidents.ackedAt")}</dt>
              <dd>{formatDateTime(incident.ack_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("incidents.step")}</dt>
              <dd className="mono">{incident.step_id ?? "—"}</dd>
            </div>
          </dl>
        </Card>
        <Card title={t("incidents.timeline")}>
          {events.length === 0 ? (
            <EmptyState compact title={t("incidents.noEvents")} />
          ) : (
            <ol className="timeline">
              {events.map((event) => (
                <li className="timeline-item" key={`${event.kind}-${event.at}-${event.run_id ?? ""}`}>
                  <span className="timeline-dot" aria-hidden="true" />
                  <div>
                    <p className="timeline-title">{eventLabel(event.kind, t)}</p>
                    <p className="row-sub">{formatDateTime(event.at, tag)}</p>
                    {event.run_id ? (
                      <a
                        className="btn btn-ghost btn-small"
                        href={`#/runs/${encodeURIComponent(event.run_id)}`}
                      >
                        {t("incidents.relatedRun")}
                        <Icon name="arrowRight" />
                      </a>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}

function eventLabel(kind: string, t: ReturnType<typeof useApp>["t"]): string {
  const normalized = kind.toLowerCase();
  if (normalized === "opened" || normalized === "open") return t("incidents.eventOpened");
  if (normalized === "failed" || normalized === "failure") return t("incidents.eventFailed");
  if (normalized === "resolved") return t("incidents.eventResolved");
  if (normalized === "acked" || normalized === "acknowledged") return t("incidents.eventAcked");
  return titleCase(kind);
}
