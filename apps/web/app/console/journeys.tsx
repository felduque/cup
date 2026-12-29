"use client";

import {useEffect, useState, type FormEvent} from "react";
import type {Journey} from "../lib/api";
import {type Confirmation,type V2,monitor,engines,newMonitor,networkFrequencies,MonitorDefinition,Confirmations} from "../lib/monitor-editor";
import {MonitorBuilder,Rules} from "./monitor-builder";
import {
  createSecret,
  runJourney,
  saveJourney,
} from "../lib/api";
import {
  createDefinition,
  FREQUENCIES,
  sealDefinition,
  validateDefinition,
  type EditorDefinition,
} from "../lib/editor";
import {formatDateTime} from "../lib/format";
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
import {describeStep} from "./step-text";
import {RunTable} from "./shared";
import {useApp} from "./context";

function scheduleText(minutes: number | null, t: ReturnType<typeof useApp>["t"]): string {
  return minutes === null
    ? t("journeys.manualOnly")
    : t("journeys.scheduleEvery", {minutes});
}

export function JourneysView() {
  const {t, tag, overview, canWrite, dataState, dataError, refreshData} = useApp();

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("journeys.title")} description={t("journeys.subtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const journeys = overview?.journeys ?? [];
  const stores = overview?.stores ?? [];
  const storeName = (id: string) =>
    stores.find((store) => store.id === id)?.name ?? t("common.unknown");

  if (!overview) {
    return (
      <div className="view">
        <PageHeader title={t("journeys.title")} description={t("journeys.subtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.configure")}
        title={t("journeys.title")}
        description={t("journeys.subtitle")}
        actions={
          canWrite ? (
            <a className="btn btn-primary" href="#/journeys/new">
              <Icon name="plus" />
              {t("journeys.new")}
            </a>
          ) : null
        }
      />
      {stores.length === 0 ? (
        <Card>
          <EmptyState
            title={t("journeys.noStoresTitle")}
            description={t("journeys.noStoresBody")}
            actions={
              canWrite ? (
                <a className="btn btn-primary" href="#/stores/new">
                  {t("stores.new")}
                </a>
              ) : undefined
            }
          />
        </Card>
      ) : journeys.length === 0 ? (
        <Card>
          <EmptyState
            title={t("journeys.emptyTitle")}
            description={t("journeys.emptyBody")}
            actions={
              canWrite ? (
                <a className="btn btn-primary" href="#/journeys/new">
                  <Icon name="plus" />
                  {t("journeys.new")}
                </a>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card>
          <div className="table-wrap">
            <table>
              <caption className="visually-hidden">{t("journeys.title")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("common.name")}</th>
                  <th scope="col">{t("journeys.store")}</th>
                  <th scope="col">{t("journeys.schedule")}</th>
                  <th scope="col">{t("common.revision")}</th>
                  <th scope="col">{t("journeys.nextRun")}</th>
                  <th scope="col">{t("common.status")}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t("common.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {journeys.map((journey) => (
                  <tr key={journey.id}>
                    <td>
                      <a className="row-link" href={`#/journeys/${encodeURIComponent(journey.id)}`}>
                        {journey.name}
                      </a>
                      <Badge tone="info">{monitor(journey.definition)?.task.engine??"BROWSER"}</Badge>
                      {journey.description ? (
                        <span className="row-sub">{journey.description}</span>
                      ) : null}
                    </td>
                    <td>{storeName(journey.store_id)}</td>
                    <td>{scheduleText(journey.minutes, t)}</td>
                    <td>{journey.revision}</td>
                    <td className="nowrap">{formatDateTime(journey.next_at, tag)}</td>
                    <td>
                      <StatusBadge
                        status={journey.active ? "ACTIVE" : "INACTIVE"}
                        label={journey.active ? t("common.active") : t("common.inactive")}
                      />
                    </td>
                    <td className="table-action">
                      <a
                        className="btn btn-ghost btn-small"
                        href={`#/journeys/${encodeURIComponent(journey.id)}`}
                        aria-label={`${t("journeys.view")}: ${journey.name}`}
                      >
                        <Icon name="arrowRight" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

export function JourneyCreateView({editing}:{editing?:Journey}={}) {
  const {
    t,
    overview,
    canWrite,
    workspaceId,
    refreshData,
    navigate,
    dataState,
    dataError,
  } = useApp();
  const stores = overview?.stores ?? [];
  const [storeId, setStoreId] = useState(editing?.store_id??stores[0]?.id ?? "");
  const [name, setName] = useState(editing?.name??"");
  const [description, setDescription] = useState(editing?.description??"");
  const [minutes, setMinutes] = useState(String(editing?.minutes??""));
  const [active, setActive] = useState(editing?.active??true);
  const [draft,setDraft]=useState<V2|null>(()=>monitor(editing?.definition));
  const [rules,setRules]=useState<Confirmation[]>(editing?.confirmations??[]);
  const frequencyOptions=draft?.task.engine==="API"||draft?.task.engine==="HTTP"?networkFrequencies:FREQUENCIES;
  const title=editing?t("journeys.editorTitle"):t("journeys.createTitle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!storeId && stores[0]) setStoreId(stores[0].id);
  }, [stores, storeId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!workspaceId) {
      setError(t("error.workspaceRequired"));
      return;
    }
    if (!storeId || !name.trim()) {
      setError(t("error.required"));
      return;
    }
    setBusy(true);
    try {
      const definition: EditorDefinition = createDefinition();
      if((draft&&!MonitorDefinition.safeParse(draft).success)||!Confirmations.safeParse(rules).success){
        setError(t("monitor.invalid"));
        return;
      }
      const result = await saveJourney(workspaceId, editing?.id??null, {
        storeId,
        name: name.trim(),
        description: description.trim(),
        active,
        minutes: minutes === "" ? null : Number(minutes),
        definition: draft??sealDefinition(definition),
        confirmations:rules,
      });
      refreshData();
      if(editing)navigate(`journeys/${editing.id}`);
      else if ("id" in result) navigate(`journeys/${result.id}${draft?"":"/edit"}`);
      else navigate("journeys");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (!canWrite) {
    return (
      <div className="view">
        <PageHeader title={t("journeys.createTitle")} />
        <Notice tone="warn" title={t("validation.readOnly")}>
          {t("error.accessDenied")}
        </Notice>
      </div>
    );
  }

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("journeys.createTitle")} description={t("journeys.createSubtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  if (!overview && (dataState === "loading" || dataState === "idle")) {
    return (
      <div className="view">
        <PageHeader title={t("journeys.createTitle")} description={t("journeys.createSubtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  if (stores.length === 0) {
    return (
      <div className="view">
        <PageHeader title={t("journeys.createTitle")} description={t("journeys.createSubtitle")} />
        <Card>
          <EmptyState
            title={t("journeys.noStoresTitle")}
            description={t("journeys.noStoresBody")}
            actions={
              <a className="btn btn-primary" href="#/stores/new">
                {t("stores.new")}
              </a>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.journeys")}
        title={title}
        description={editing?editing.name:t("journeys.createSubtitle")}
        actions={
          <a className="btn btn-ghost" href="#/journeys">
            <Icon name="chevronLeft" />
            {t("common.back")}
          </a>
        }
      />
      {error ? <Notice tone="bad" title={t("error.formInvalid")}>{error}</Notice> : null}
      <form className="form-card" onSubmit={submit}>
        <fieldset disabled={busy}>
          <legend className="visually-hidden">{title}</legend>
          <div className="form-grid">
            <label className="field">{t("monitor.engine")}
              <select disabled={!!editing} value={draft?.task.engine??"BROWSER"} onChange={e=>{
                const engine=engines.find(k=>k===e.target.value);
                setDraft(engine&&engine!=="BROWSER"?newMonitor(engine):null);
                setMinutes("");
              }}>{engines.map(engine=><option key={engine}>{engine}</option>)}</select>
            </label>
            <div className="field field-wide">
              <label htmlFor="journey-name">{t("journeys.name")}</label>
              <input
                id="journey-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
              />
            </div>
            <div className="field">
              <label htmlFor="journey-store">{t("journeys.storeField")}</label>
              <select
                id="journey-store"
                disabled={!!editing}
                value={storeId}
                onChange={(event) => {
                  setStoreId(event.target.value);
                  setDraft(current=>{
                    if(!current)return null;
                    const copy=structuredClone(current);
                    const tasks=copy.task.engine==="HYBRID"?copy.task.segments.map(s=>s.task):[copy.task];
                    for(const task of tasks)if(task.engine==="API")delete task.auth;
                    return copy;
                  });
                }}
                required
              >
                {stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="journey-schedule">{t("journeys.scheduleField")}</label>
              <select
                id="journey-schedule"
                value={minutes}
                onChange={(event) => setMinutes(event.target.value)}
              >
                <option value="">{t("journeys.manualOnly")}</option>
                {frequencyOptions.map((frequency) => (
                  <option key={frequency} value={frequency}>
                    {t("journeys.scheduleEvery", {minutes: frequency})}
                  </option>
                ))}
              </select>
            </div>
            <div className="field field-wide">
              <label htmlFor="journey-description">{t("journeys.description")}</label>
              <textarea
                id="journey-description"
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={500}
              />
            </div>
            <div className="field field-check">
              <label className="check-row" htmlFor="journey-active">
                <input
                  id="journey-active"
                  type="checkbox"
                  checked={active}
                  onChange={(event) => setActive(event.target.checked)}
                />
                <span>{t("journeys.activeField")}</span>
              </label>
            </div>
          </div>
          {draft&&<MonitorBuilder key={draft.task.engine} draft={draft} change={setDraft} storeId={storeId}/>}
          <Rules rules={rules} change={setRules} id={editing?.id}/>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Icon name="check" />
              {editing?t("journeys.save"):busy ? t("journeys.creating") : t("journeys.create")}
            </button>
            <a className="btn btn-ghost" href="#/journeys">
              {t("common.cancel")}
            </a>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

export function JourneyDetailView({journeyId}: {journeyId: string}) {
  const {
    t,
    tag,
    overview,
    canWrite,
    workspaceId,
    refreshData,
    navigate,
    dataState,
    dataError,
  } = useApp();
  const journey = overview?.journeys.find((item) => item.id === journeyId);
  const [until, setUntil] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  if (!journey) {
    if (dataState === "loading" || dataState === "idle") {
      return <LoadingState label={t("common.loading")} />;
    }
    return (
      <div className="view">
        <PageHeader title={t("journeys.title")} />
        <ErrorState
          title={t("journeys.notFound")}
          message={dataError ? t(dataError.key) : undefined}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const v2=monitor(journey.definition);
  const report = validateDefinition(v2?.task.engine==="BROWSER"?v2.task.journey:journey.definition);
  const allSteps = report.valid ? report.definition.steps : [];
  const store = overview?.stores.find((item) => item.id === journey.store_id);
  const runs = (overview?.runs ?? []).filter((run) => run.journey_id === journey.id);
  const definition = report.valid ? report.definition : null;

  async function triggerRun() {
    if (!workspaceId) return;
    setRunning(true);
    setRunError(null);
    try {
      const result = await runJourney(workspaceId, journeyId, until || undefined);
      refreshData();
      navigate(`runs/${result.id}`);
    } catch (caught) {
      setRunError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.journeys")}
        title={journey.name}
        description={journey.description || t("journeys.subtitle")}
        actions={
          <>
            <a className="btn btn-ghost" href="#/journeys">
              <Icon name="chevronLeft" />
              {t("common.back")}
            </a>
            {canWrite ? (
              <a className="btn btn-primary" href={`#/journeys/${encodeURIComponent(journey.id)}/edit`}>
                <Icon name="settings" />
                {t("journeys.edit")}
              </a>
            ) : null}
          </>
        }
      />
      <div className="tag-row">
        <StatusBadge
          status={journey.active ? "ACTIVE" : "INACTIVE"}
          label={journey.active ? t("common.active") : t("common.inactive")}
        />
        <Badge tone="info">{t("journeys.revision", {revision: journey.revision})}</Badge>
        <Badge tone="neutral">{scheduleText(journey.minutes, t)}</Badge>
        <Badge tone="neutral">{store?.name ?? t("common.unknown")}</Badge>
      </div>

      <div className="split-grid">
        <Card title={t("journeys.scheduleCard")}>
          <dl className="detail-list">
            <div>
              <dt>{t("journeys.schedule")}</dt>
              <dd>{scheduleText(journey.minutes, t)}</dd>
            </div>
            <div>
              <dt>{t("journeys.nextRun")}</dt>
              <dd>{formatDateTime(journey.next_at, tag)}</dd>
            </div>
            <div>
              <dt>{t("common.revision")}</dt>
              <dd>{journey.revision}</dd>
            </div>
            <div>
              <dt>{t("common.store")}</dt>
              <dd>
                {store ? (
                  <a className="link" href={`#/stores/${encodeURIComponent(store.id)}`}>
                    {store.name}
                  </a>
                ) : (
                  t("common.unknown")
                )}
              </dd>
            </div>
          </dl>
        </Card>
        <Card title={t("journeys.runNow")} description={t("journeys.untilHint")}>
          {runError ? <Notice tone="bad">{runError}</Notice> : null}
          <div className="field">
            <label htmlFor="run-until">{v2?.task.engine==="HYBRID"?t("monitor.preview"):t("journeys.stopAfter")}</label>
            <select
              id="run-until"
              value={until}
              onChange={(event) => setUntil(event.target.value)}
              disabled={!canWrite || running}
            >
              <option value="">{t("journeys.runAll")}</option>
              {v2?.task.engine==="HYBRID"&&v2.task.segments.map((s,i)=><option key={String(i+1)} value={i+1}>{i+1} · {s.task.engine}</option>)}
              {allSteps
                .filter((step) => step.enabled)
                .map((step) => (
                  <option key={step.id} value={step.id}>
                    {describeStep(step, t)}
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={triggerRun}
            disabled={!canWrite || running}
          >
            <Icon name="runs" />
            {running ? t("journeys.startingRun") : t("journeys.runNow")}
          </button>
        </Card>
      </div>

      <Card
        title={t("journeys.definitionCard")}
        description={
          definition
            ? t("journeys.definitionSummary", {
                steps: definition.steps.length,
                device: definition.device,
                locale: definition.locale,
              })
            : undefined
        }
      >
        {v2&&!definition?<MonitorSummary draft={v2}/>:!definition ? (
          <Notice tone="bad" title={t("journeys.invalid")}>
            {report.issues.join(" · ")}
          </Notice>
        ) : (
          <ol className="step-preview">
            {definition.steps.map((step, index) => (
              <li key={step.id} className={step.enabled ? "" : "is-disabled"}>
                <div className="step-preview-head">
                  <span className="step-number">{index + 1}</span>
                  <div>
                    <p>{describeStep(step, t)}</p>
                    <p className="row-sub">
                      <code>{step.id}</code> · {t("common.timeout")}: {step.timeoutMs} ms
                    </p>
                  </div>
                  {!step.enabled ? (
                    <Badge tone="neutral">{t("common.disabled")}</Badge>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <SecretsPanel />

      <Card title={t("journeys.recentRuns")}>
        <RunTable runs={runs.slice(0, 8)} />
      </Card>
    </div>
  );
}

export function SecretsView() {
  const {t} = useApp();
  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.configure")}
        title={t("common.secrets")}
        description={t("journeys.secretsHint")}
      />
      <SecretsPanel />
    </div>
  );
}

export function MonitorSummary({draft}:{draft:V2}){
  const {t}=useApp();
  const segments=draft.task.engine==="HYBRID"?draft.task.segments:[{task:draft.task,enabled:true,when:"ALWAYS"}];
  return <ol className="step-preview">{segments.map(({task,enabled,when},i)=>
    <li key={String(i+1)}><strong>{i+1} · {task.engine}</strong> · {enabled?when:t("common.disabled")}
      <p className="row-sub">{task.engine==="BROWSER"?task.journey.steps.map(s=>describeStep(s,t)).join(" → "):`${task.method} ${task.path}`}</p>
    </li>)}</ol>;
}
function SecretsPanel() {
  const {t, overview, canWrite, workspaceId, refreshData} = useApp();
  const secrets = overview?.secrets ?? [];
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [destination,setDestination]=useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{tone: "ok" | "bad"; text: string} | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!workspaceId || !name.trim() || !value) {
      setMessage({tone: "bad", text: t("error.required")});
      return;
    }
    setBusy(true);
    try {
      await createSecret(workspaceId, {name: name.trim(), value,storeId:destination||undefined});
      setValue("");
      setName("");
      setMessage({tone: "ok", text: t("journeys.secretSaved")});
      refreshData();
    } catch (caught) {
      setMessage({
        tone: "bad",
        text: caught instanceof Error ? caught.message : t("error.saveFailed"),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("journeys.secretsCard")} description={t("journeys.secretsHint")}>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {secrets.length === 0 ? (
        <p className="muted">{t("journeys.noSecrets")}</p>
      ) : (
        <ul className="secret-list">
          {secrets.map((secret) => (
            <li key={secret.id}>
              <Icon name="secrets" />
              <span>{secret.name}</span>
              <code>{secret.id.slice(0, 8)}</code>
            </li>
          ))}
        </ul>
      )}
      {canWrite ? (
        <form onSubmit={submit} className="inline-form">
          <label className="field">{t("monitor.scope")}<select value={destination} onChange={e=>setDestination(e.target.value)}>
            <option value="">Browser</option>
            {overview?.stores.filter(s=>s.url.startsWith("https:")&&s.domains.some(d=>d.origin===s.url&&d.verified)).map(s=><option key={s.id} value={s.id}>API · {s.url}</option>)}
          </select></label>
          <div className="field">
            <label htmlFor="secret-name">{t("journeys.secretName")}</label>
            <input
              id="secret-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
              autoComplete="off"
            />
          </div>
          <div className="field">
            <label htmlFor="secret-value">{t("journeys.secretValue")}</label>
            <input
              id="secret-value"
              type="password"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoComplete="new-password"
            />
          </div>
          <button className="btn btn-secondary" type="submit" disabled={busy}>
            <Icon name="plus" />
            {busy ? t("journeys.addingSecret") : t("journeys.addSecret")}
          </button>
        </form>
      ) : null}
    </Card>
  );
}
