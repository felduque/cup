"use client";

import {useEffect, useState} from "react";
import {
  ApiError,
  artifactUrl,
  cancelRun,
  isRunActive,
  runDetail as fetchRunDetail,
  type Attempt,
  type RunDetail,
} from "../lib/api";
import {toEditorDefinition} from "../lib/editor";
import {monitor} from "../lib/monitor-editor";
import {MonitorSummary} from "./journeys";
import {formatBytes, formatDateTime, formatDuration, formatNumber} from "../lib/format";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  LoadingState,
  Notice,
  PageHeader,
  Pagination,
  StatusBadge,
} from "../lib/ui";
import {describeStep} from "./step-text";
import {FilterBar, KindBadge, RunTable, stepOutcomeLabel} from "./shared";
import {statusLabel, useApp} from "./context";

export function RunsView() {
  const {
    t,
    overview,
    filters,
    setFilters,
    refreshData,
    dataState,
    dataError,
  } = useApp();

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("runs.title")} description={t("runs.subtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const runs = overview?.runs ?? [];
  const hasNext = runs.length >= 25;

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.observe")}
        title={t("runs.title")}
        description={t("runs.subtitle")}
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
      <Card>
        <RunTable runs={runs} />
        <Pagination
          page={filters.page}
          hasNext={hasNext}
          onPrevious={() => setFilters({page: Math.max(1, filters.page - 1)})}
          onNext={() => setFilters({page: filters.page + 1})}
          labels={{
            page: t("common.page"),
            previous: t("common.previous"),
            next: t("common.next"),
          }}
        />
      </Card>
    </div>
  );
}

export function RunDetailView({runId}: {runId: string}) {
  const {t, tag, overview, workspaceId, canWrite, dataState, dataError} = useApp();
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset local state when the targeted run changes
  useEffect(() => {
    setDetail(null);
    setError(null);
  }, [runId, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is an explicit refetch trigger
  useEffect(() => {
    if (!workspaceId) {
      setLoading(false);
      setError(t("error.workspaceRequired"));
      return;
    }
    let active = true;
    setLoading(true);
    fetchRunDetail(workspaceId, runId)
      .then((data) => {
        if (!active) return;
        setDetail(data);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        if (caught instanceof ApiError && caught.status === 401) {
          setError(t("error.sessionExpired"));
        } else {
          setError(caught instanceof Error ? caught.message : t("error.loadFailed"));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspaceId, runId, reload, t]);

  useEffect(() => {
    if (!autoRefresh || !detail || !isRunActive(detail.run.status)) return;
    const interval = window.setInterval(() => setReload((value) => value + 1), 5000);
    return () => window.clearInterval(interval);
  }, [autoRefresh, detail]);

  const journey = overview?.journeys.find((item) => item.id === detail?.run.journey_id);
  const store = overview?.stores.find((item) => item.id === detail?.run.store_id);
  const v2=monitor(detail?.definition);
  const definition = detail ? toEditorDefinition(v2?.task.engine==="BROWSER"?v2.task.journey:detail.definition) : null;
  const stepById = new Map(
    (definition?.steps ?? []).map((step) => [step.id, describeStep(step, t)]),
  );

  async function cancel() {
    if (!workspaceId || !detail) return;
    setCancelling(true);
    setCancelMessage(null);
    try {
      await cancelRun(workspaceId, detail.run.id);
      setCancelMessage(t("runs.cancelled"));
      setConfirmCancel(false);
      setReload((value) => value + 1);
    } catch (caught) {
      setCancelMessage(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setCancelling(false);
    }
  }

  if (loading && !detail) {
    return (
      <div className="view">
        <PageHeader title={t("runs.detailTitle")} />
        <LoadingState label={t("common.loading")} rows={4} />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="view">
        <PageHeader title={t("runs.detailTitle")} />
        <ErrorState
          title={t("runs.notFound")}
          message={error ?? (dataError ? t(dataError.key) : dataState === "loading" ? t("common.loading") : undefined)}
          onRetry={() => setReload((value) => value + 1)}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const run = detail.run;
  const stepName = (id: string | null) =>
    id ? (stepById.get(id) ?? id) : t("common.unknown");

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.runs")}
        title={t("runs.detailTitle")}
        description={`${journey?.name ?? run.journey_id} · ${store?.name ?? run.store_id}`}
        actions={
          <>
            <a className="btn btn-ghost" href="#/runs">
              <Icon name="chevronLeft" />
              {t("common.back")}
            </a>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setReload((value) => value + 1)}
            >
              <Icon name="refresh" />
              {t("runs.refresh")}
            </button>
          </>
        }
      />
      <div className="tag-row">
        <StatusBadge status={run.status} label={statusLabel(run.status, t)} />
        <KindBadge kind={run.kind} t={t} />
        <Badge tone="neutral">{t("journeys.revision", {revision: run.revision})}</Badge>
        <Badge tone="neutral">{run.engine} · {run.device}</Badge>
        {isRunActive(run.status) && canWrite ? (
          <button
            type="button"
            className="btn btn-danger btn-small"
            onClick={() => setConfirmCancel(true)}
          >
            <Icon name="x" />
            {t("runs.cancel")}
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="refresh-bar" role="status">
          <span className="spinner" aria-hidden="true" />
          {t("common.loading")}
        </div>
      ) : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {cancelMessage ? <Notice tone="ok">{cancelMessage}</Notice> : null}
      {confirmCancel ? (
        <Notice tone="bad" title={t("runs.cancelConfirm")}>
          <div className="tag-row">
            <button type="button" className="btn btn-danger btn-small" onClick={cancel} disabled={cancelling}>
              {cancelling ? t("runs.cancelling") : t("common.confirm")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => setConfirmCancel(false)}
            >
              {t("common.cancel")}
            </button>
          </div>
        </Notice>
      ) : null}
      {run.error || run.message ? (
        <Notice tone="bad" title={t("runs.error")}>
          {[run.error, run.message, run.step_id ? stepName(run.step_id) : null]
            .filter(Boolean)
            .join(" · ")}
        </Notice>
      ) : null}

      <div className="summary-grid">
        <Card title={t("runs.history")}>
          <dl className="detail-list">
            <div>
              <dt>{t("runs.runId")}</dt>
              <dd><code>{run.id}</code></dd>
            </div>
            <div>
              <dt>{t("runs.journeyRevision")}</dt>
              <dd>{run.revision}</dd>
            </div>
            <div>
              <dt>{t("runs.queuedAt")}</dt>
              <dd>{formatDateTime(run.queued_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("runs.startedAt")}</dt>
              <dd>{formatDateTime(run.started_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("runs.finishedAt")}</dt>
              <dd>{formatDateTime(run.finished_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("runs.duration")}</dt>
              <dd>{formatDuration(run.duration_ms)}</dd>
            </div>
            <div>
              <dt>{t("runs.attempts")}</dt>
              <dd>{formatNumber(run.attempts)}</dd>
            </div>
          </dl>
        </Card>
        <Card title={t("runs.snapshot")} description={t("runs.definitionVersion", {revision: run.revision})}>
          {v2&&!definition?<MonitorSummary draft={v2}/>:definition ? (
            <ol className="step-preview compact">
              {definition.steps.map((step, index) => (
                <li key={step.id} className={step.enabled ? "" : "is-disabled"}>
                  <span className="step-number">{index + 1}</span>
                  <span>{describeStep(step, t)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">{t("journeys.invalid")}</p>
          )}
        </Card>
      </div>

      {detail.usage&&<Card title={t("monitoring.consumption")}>
        <p>HTTP: {detail.usage.http_requests} · API: {detail.usage.api_requests} · {t("monitor.launches")}: {detail.usage.browser_launches} · Browser: {formatDuration(detail.usage.browser_ms)} · {t("monitor.transfer")}: {formatBytes(Number(detail.usage.transfer_bytes))}</p>
      </Card>}
      {detail.related?.length>0&&<Card title={t("monitor.related")}>
        {detail.related.map(other=><p key={other.id}><a className="link" href={`#/runs/${other.id}`}>{other.engine} · {statusLabel(other.status,t)}</a> · {other.trigger_reason??run.trigger_reason} · {other.correlation??run.correlation}</p>)}
      </Card>}
      <Card
        title={t("runs.steps")}
        actions={
          <label className="check-row" htmlFor="auto-refresh">
            <input
              id="auto-refresh"
              type="checkbox"
              checked={autoRefresh}
              onChange={(event) => setAutoRefresh(event.target.checked)}
            />
            <span>{t("runs.autoRefresh")}</span>
          </label>
        }
      >
        {detail.attempts.length === 0 ? (
          <EmptyState compact title={t("runs.noAttempts")} />
        ) : (
          <div className="attempt-list">
            {detail.attempts.map((attempt) => (
              <AttemptCard
                key={attempt.number}
                attempt={attempt}
                stepName={stepName}
                t={t}
              />
            ))}
          </div>
        )}
      </Card>

      <Card title={t("runs.evidence")} description={t("runs.evidenceHint")}>
        {detail.artifacts.length === 0 ? (
          <EmptyState compact title={t("runs.noEvidence")} />
        ) : (
          <div className="evidence-grid">
            {detail.artifacts.map((artifact) => {
              const name = stepName(artifact.step_id);
              return (
                <figure className="evidence-card" key={artifact.id}>
                  <a
                    href={workspaceId ? artifactUrl(workspaceId, artifact.id) : "#"}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t("runs.openEvidence", {name})}
                  >
                    {workspaceId ? (
                      // biome-ignore lint/performance/noImgElement: same-origin artifact stream with session cookies
                      <img
                        src={artifactUrl(workspaceId, artifact.id)}
                        alt={`${t("runs.evidence")}: ${name}`}
                        loading="lazy"
                      />
                    ) : null}
                  </a>
                  <figcaption>
                    <span>{name}</span>
                    <span className="row-sub">{formatBytes(artifact.bytes, tag)}</span>
                  </figcaption>
                </figure>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

function AttemptCard({
  attempt,
  stepName,
  t,
}: {
  attempt: Attempt;
  stepName: (id: string | null) => string;
  t: ReturnType<typeof useApp>["t"];
}) {
  return (
    <article className="attempt-card">
      <header>
        <h3>{t("runs.attemptNumber", {number: attempt.number, status: stepOutcomeLabel(attempt.status, t)})}</h3>
        <div className="tag-row">
          <StatusBadge status={attempt.status} label={stepOutcomeLabel(attempt.status, t)} />
          <span className="muted">{formatDuration(attempt.duration_ms)}</span>
        </div>
      </header>
      {attempt.error ? <Notice tone="bad">{attempt.error}</Notice> : null}
      {attempt.steps.length === 0 ? (
        <p className="muted">{t("runs.noStepOutcomes")}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("runs.step")}</th>
                <th scope="col">{t("runs.outcome")}</th>
                <th scope="col">{t("common.duration")}</th>
                <th scope="col">{t("runs.httpStatus")}</th>
                <th scope="col">{t("runs.finalUrl")}</th>
              </tr>
            </thead>
            <tbody>
              {attempt.steps.map((step) => (
                <tr key={`${attempt.number}-${step.id}`}>
                  <td>{step.engine?`${step.id} · ${step.engine}`:stepName(step.id)}
                    {step.steps?.length?<ol className="step-preview">{step.steps.map(child=><li key={child.id}>{child.id} · {stepOutcomeLabel(child.status,t)} · {formatDuration(child.durationMs)}</li>)}</ol>:null}
                  </td>
                  <td>
                    <StatusBadge
                      status={step.status}
                      label={stepOutcomeLabel(step.status, t)}
                    />
                    {step.error ? <span className="row-sub">{step.error}</span> : null}
                    {step.reason&&<span className="row-sub">{step.warning?"⚠ ":""}{step.reason}</span>}
                  </td>
                  <td>{formatDuration(step.durationMs)}</td>
                  <td>{step.http ?? "—"}</td>
                  <td className="mono url-cell" title={step.url ?? ""}>
                    {step.url ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="diagnostics">
        <h4>{t("runs.diagnostics")}</h4>
        {attempt.diagnostics.length === 0 ? (
          <p className="muted">{t("runs.noDiagnostics")}</p>
        ) : (
          <ul>
            {attempt.diagnostics.map((line) => (
              <li key={`${attempt.number}-${line}`}>
                <code>{line}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}
