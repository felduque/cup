"use client";

import {useEffect, useState, type FormEvent} from "react";
import {saveJourney} from "../lib/api";
import {type Confirmation,monitor} from "../lib/monitor-editor";
import {JourneyCreateView} from "./journeys";
import {Rules} from "./monitor-builder";
import {
  ACTIONS,
  addStep,
  definitionRuleViolations,
  duplicateStep,
  FREQUENCIES,
  LOCATORS,
  moveStep,
  PRESS_KEYS,
  removeStep,
  setStepEnabled,
  stepUsesLocator,
  stepUsesValue,
  toEditorDefinition,
  updateStep,
  validateDefinition,
  type EditorAction,
  type EditorDefinition,
  type EditorLocator,
  type EditorStep,
} from "../lib/editor";
import type {MessageKey} from "../lib/i18n";
import {
  Badge,
  Card,
  ErrorState,
  Icon,
  LoadingState,
  Notice,
  PageHeader,
  StatusBadge,
} from "../lib/ui";
import {useApp} from "./context";
import {describeStep, stepFieldLabel} from "./step-text";

function optionalNumber(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function numberField(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function JourneyEditorView({journeyId}: {journeyId: string}) {
  const {t, overview, canWrite, workspaceId, refreshData, dataState, dataError} = useApp();
  const journey = overview?.journeys.find((item) => item.id === journeyId);
  const secrets = overview?.secrets.filter(s=>!s.origin) ?? [];
  const [rules,setRules]=useState<Confirmation[]>([]);

  const [initializedKey, setInitializedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditorDefinition | null>(null);
  const [parseIssues, setParseIssues] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [active, setActive] = useState(true);
  const [minutes, setMinutes] = useState("");
  const [baseline, setBaseline] = useState("");
  const [addAction, setAddAction] = useState<EditorAction>("click");
  const [addSecret, setAddSecret] = useState(secrets[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!journey) return;
    const key = `${journey.id}:${journey.revision}`;
    if (initializedKey === key) return;
    const loaded = toEditorDefinition(journey.definition);
    const report = validateDefinition(journey.definition);
    setParseIssues(report.valid ? [] : report.issues);
    setDraft(loaded);
    setRules(journey.confirmations??[]);
    setName(journey.name);
    setDescription(journey.description ?? "");
    setActive(journey.active);
    setMinutes(journey.minutes === null ? "" : String(journey.minutes));
    setBaseline(
      JSON.stringify({
        name: journey.name,
        description: journey.description ?? "",
        active: journey.active,
        minutes: journey.minutes === null ? "" : String(journey.minutes),
        draft: loaded,
        rules:journey.confirmations??[],
      }),
    );
    setInitializedKey(key);
  }, [journey, initializedKey]);

  useEffect(() => {
    if (!secrets.some((secret) => secret.id === addSecret)) {
      setAddSecret(secrets[0]?.id ?? "");
    }
  }, [secrets, addSecret]);

  if(journey&&monitor(journey.definition))return <JourneyCreateView key={`${journey.id}:${journey.revision}`} editing={journey}/>;
  if (!journey) {
    if (dataState === "loading" || dataState === "idle") {
      return <LoadingState label={t("common.loading")} rows={4} />;
    }
    return (
      <div className="view">
        <PageHeader title={t("journeys.editorTitle")} />
        <ErrorState
          title={t("journeys.notFound")}
          message={dataError ? t(dataError.key) : undefined}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  if (!draft) {
    return (
      <div className="view">
        <PageHeader
          eyebrow={t("nav.journeys")}
          title={t("journeys.editorTitle")}
          description={journey.name}
          actions={
            <a className="btn btn-ghost" href={`#/journeys/${encodeURIComponent(journey.id)}`}>
              <Icon name="chevronLeft" />
              {t("journeys.backToJourney")}
            </a>
          }
        />
        <ErrorState
          title={t("journeys.invalid")}
          message={parseIssues.join(" · ")}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const report = validateDefinition(draft);
  const currentSnapshot = JSON.stringify({name, description, active, minutes, draft,rules});
  const dirty = currentSnapshot !== baseline;
  const activeDraft = draft;
  const activeJourney = journey;
  const ruleMessages = definitionRuleViolations(activeDraft).map((rule) =>
    rule === "duplicateId" ? t("validation.duplicateId") : t("validation.navigateFirst"),
  );
  const issueMessages = report.valid
    ? []
    : [
        ...ruleMessages,
        ...report.issues.filter(
          (issue) => !issue.includes("Unique IDs and an initial navigation required"),
        ),
      ];
  if (!report.valid && issueMessages.length === 0) issueMessages.push(t("validation.attack"));

  function patchDraft(next: EditorDefinition) {
    setDraft(next);
    setSavedNotice(null);
    setError(null);
  }

  function patchStep(id: string, patch: Partial<Omit<EditorStep, "id">>) {
    patchDraft(updateStep(activeDraft, id, patch));
  }

  function patchLocator(step: EditorStep, patch: Partial<EditorLocator>) {
    const name = patch.name !== undefined ? patch.name : (step.locator?.name ?? "");
    patchStep(step.id, {
      locator: {
        by: patch.by ?? step.locator?.by ?? "role",
        value: patch.value ?? step.locator?.value ?? "",
        ...(name ? {name} : {}),
      },
    });
  }

  function addCurrentStep() {
    if (addAction === "fill" && !addSecret) return;
    patchDraft(
      addStep(activeDraft, addAction, {
        secretId: addAction === "fill" ? addSecret : undefined,
      }),
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!workspaceId) {
      setError(t("error.workspaceRequired"));
      return;
    }
    const checked = validateDefinition(draft);
    if (!checked.valid) {
      setError(t("journeys.invalid"));
      return;
    }
    if (!name.trim()) {
      setError(t("error.required"));
      return;
    }
    setBusy(true);
    try {
      await saveJourney(workspaceId, activeJourney.id, {
        storeId: activeJourney.store_id,
        name: name.trim(),
        description: description.trim(),
        active,
        minutes: minutes === "" ? null : Number(minutes),
        definition: checked.definition,
        confirmations:rules,
      });
      setSavedNotice(t("journeys.savedDetail", {revision: activeJourney.revision + 1}));
      refreshData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const addDisabled =
    !canWrite || busy || (addAction === "fill" && !addSecret) || !draft;

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("journeys.editorTitle")}
        title={journey.name}
        description={t("journeys.editorSubtitle")}
        actions={
          <>
            <a className="btn btn-ghost" href={`#/journeys/${encodeURIComponent(journey.id)}`}>
              <Icon name="chevronLeft" />
              {t("journeys.backToJourney")}
            </a>
            <Badge tone="info">{t("journeys.revision", {revision: journey.revision})}</Badge>
            {dirty ? <Badge tone="warn">{t("journeys.unsaved")}</Badge> : null}
          </>
        }
      />
      {!canWrite ? (
        <Notice tone="warn" title={t("validation.readOnly")}>
          {t("error.accessDenied")}
        </Notice>
      ) : null}
      {savedNotice ? <Notice tone="ok">{savedNotice}</Notice> : null}
      {error ? <Notice tone="bad" title={t("error.formInvalid")}>{error}</Notice> : null}

      <form onSubmit={submit} className="editor-form">
        <fieldset disabled={!canWrite || busy} className="editor-fieldset">
          <legend className="visually-hidden">{t("journeys.editorTitle")}</legend>
          <Card title={t("journeys.editorSettings")}>
            <div className="form-grid">
              <div className="field field-wide">
                <label htmlFor="editor-name">{t("journeys.name")}</label>
                <input
                  id="editor-name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setSavedNotice(null);
                  }}
                  required
                  maxLength={200}
                />
              </div>
              <div className="field field-wide">
                <label htmlFor="editor-description">{t("journeys.description")}</label>
                <textarea
                  id="editor-description"
                  rows={2}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={500}
                />
              </div>
              <div className="field">
                <label htmlFor="editor-schedule">{t("journeys.scheduleField")}</label>
                <select
                  id="editor-schedule"
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                >
                  <option value="">{t("journeys.manualOnly")}</option>
                  {FREQUENCIES.map((frequency) => (
                    <option key={frequency} value={frequency}>
                      {t("journeys.scheduleEvery", {minutes: frequency})}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="editor-device">{t("common.device")}</label>
                <select
                  id="editor-device"
                  value={draft.device}
                  onChange={(event) =>
                    patchDraft({
                      ...draft,
                      device: event.target.value as EditorDefinition["device"],
                    })
                  }
                >
                  <option value="desktop">{t("journeys.deviceDesktop")}</option>
                  <option value="mobile">{t("journeys.deviceMobile")}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="editor-locale">{t("common.locale")}</label>
                <select
                  id="editor-locale"
                  value={draft.locale}
                  onChange={(event) =>
                    patchDraft({
                      ...draft,
                      locale: event.target.value as EditorDefinition["locale"],
                    })
                  }
                >
                  <option value="en-US">{t("journeys.localeEnglish")}</option>
                  <option value="es-ES">{t("journeys.localeSpanish")}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="editor-timeout">{t("common.timeout")} (ms)</label>
                <input
                  id="editor-timeout"
                  type="number"
                  min={1000}
                  max={120000}
                  step={500}
                  value={draft.timeoutMs}
                  onChange={(event) =>
                    patchDraft({...draft, timeoutMs: numberField(event.target.value, 45000)})
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="editor-retries">{t("common.retries")}</label>
                <input
                  id="editor-retries"
                  type="number"
                  min={0}
                  max={3}
                  value={draft.retries}
                  onChange={(event) =>
                    patchDraft({...draft, retries: numberField(event.target.value, 0)})
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="editor-width">{t("common.width")} (px)</label>
                <input
                  id="editor-width"
                  type="number"
                  min={320}
                  max={1920}
                  value={draft.width ?? ""}
                  onChange={(event) =>
                    patchDraft({...draft, width: optionalNumber(event.target.value)})
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="editor-height">{t("common.height")} (px)</label>
                <input
                  id="editor-height"
                  type="number"
                  min={320}
                  max={1200}
                  value={draft.height ?? ""}
                  onChange={(event) =>
                    patchDraft({...draft, height: optionalNumber(event.target.value)})
                  }
                />
              </div>
              <div className="field field-check">
                <label className="check-row" htmlFor="editor-active">
                  <input
                    id="editor-active"
                    type="checkbox"
                    checked={active}
                    onChange={(event) => setActive(event.target.checked)}
                  />
                  <span>{t("journeys.activeField")}</span>
                </label>
              </div>
              <div className="field field-check">
                <label className="check-row" htmlFor="editor-evidence">
                  <input
                    id="editor-evidence"
                    type="checkbox"
                    checked={draft.evidence}
                    onChange={(event) =>
                      patchDraft({...draft, evidence: event.target.checked})
                    }
                  />
                  <span>{t("common.evidence")}</span>
                </label>
              </div>
            </div>
          </Card>

          <Rules id={journey.id} rules={rules} change={setRules}/>
          <Card
            title={t("journeys.editorSteps")}
            description={t("journeys.addStepHint")}
            actions={<Badge tone="neutral">{t("journeys.stepCount", {count: draft.steps.length})}</Badge>}
          >
            <div className="add-step">
              <div className="field">
                <label htmlFor="add-action">{t("journeys.stepAction")}</label>
                <select
                  id="add-action"
                  value={addAction}
                  onChange={(event) => setAddAction(event.target.value as EditorAction)}
                >
                  {ACTIONS.map((action) => (
                    <option key={action} value={action}>
                      {t(`action.${action}` as MessageKey)}
                    </option>
                  ))}
                </select>
              </div>
              {addAction === "fill" ? (
                <div className="field">
                  <label htmlFor="add-secret">{t("journeys.stepSecret")}</label>
                  <select
                    id="add-secret"
                    value={addSecret}
                    onChange={(event) => setAddSecret(event.target.value)}
                  >
                    <option value="">{t("journeys.secretOption")}</option>
                    {secrets.map((secret) => (
                      <option key={secret.id} value={secret.id}>
                        {secret.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={addCurrentStep}
                disabled={addDisabled}
              >
                <Icon name="plus" />
                {t("journeys.addStep")}
              </button>
              {addAction === "fill" && secrets.length === 0 ? (
                <p className="hint">{t("journeys.noSecretHint")}</p>
              ) : null}
            </div>

            <div className="step-list">
              {draft.steps.map((step, index) => {
                const summary = describeStep(step, t);
                const actionLabel = t(`action.${step.action}` as MessageKey);
                return (
                  <fieldset
                    key={step.id}
                    className={`step-card ${step.enabled ? "" : "is-disabled"}`.trim()}
                  >
                    <legend className="visually-hidden">{summary}</legend>
                    <div className="step-card-head">
                      <div className="step-title">
                        <span className="step-number">{index + 1}</span>
                        <div>
                          <h3>{summary}</h3>
                          <p className="row-sub">
                            {t("journeys.stepId")}: <code>{step.id}</code> · {actionLabel}
                          </p>
                        </div>
                      </div>
                      <div className="step-tools">
                        <label className="check-row" htmlFor={`step-enabled-${step.id}`}>
                          <input
                            id={`step-enabled-${step.id}`}
                            type="checkbox"
                            checked={step.enabled}
                            onChange={(event) =>
                              patchDraft(setStepEnabled(draft, step.id, event.target.checked))
                            }
                            aria-label={t("journeys.stepEnabled", {name: summary})}
                          />
                          <span>{t("common.enabled")}</span>
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => patchDraft(moveStep(draft, step.id, -1))}
                          disabled={index === 0}
                          aria-label={t("journeys.moveUp", {name: summary})}
                        >
                          <Icon name="chevronUp" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => patchDraft(moveStep(draft, step.id, 1))}
                          disabled={index === draft.steps.length - 1}
                          aria-label={t("journeys.moveDown", {name: summary})}
                        >
                          <Icon name="chevronDown" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => patchDraft(duplicateStep(draft, step.id))}
                          aria-label={t("journeys.duplicate", {name: summary})}
                        >
                          <Icon name="copy" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon danger"
                          onClick={() => patchDraft(removeStep(draft, step.id))}
                          aria-label={t("journeys.remove", {name: summary})}
                        >
                          <Icon name="x" />
                        </button>
                      </div>
                    </div>

                    <div className="form-grid step-fields">
                      <div className="field">
                        <label htmlFor={`step-action-${step.id}`}>
                          {t("journeys.stepAction")}
                        </label>
                        <select
                          id={`step-action-${step.id}`}
                          value={step.action}
                          onChange={(event) =>
                            patchStep(step.id, {
                              action: event.target.value as EditorAction,
                            })
                          }
                        >
                          {ACTIONS.map((action) => (
                            <option key={action} value={action}>
                              {t(`action.${action}` as MessageKey)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor={`step-timeout-${step.id}`}>
                          {t("journeys.stepTimeout")}
                        </label>
                        <input
                          id={`step-timeout-${step.id}`}
                          type="number"
                          min={250}
                          max={30000}
                          step={250}
                          value={step.timeoutMs}
                          onChange={(event) =>
                            patchStep(step.id, {
                              timeoutMs: numberField(event.target.value, 6000),
                            })
                          }
                        />
                      </div>

                      {stepUsesLocator(step.action) ? (
                        <>
                          <div className="field">
                            <label htmlFor={`step-locator-by-${step.id}`}>
                              {t("journeys.locatorBy")}
                            </label>
                            <select
                              id={`step-locator-by-${step.id}`}
                              value={step.locator?.by ?? "role"}
                              onChange={(event) =>
                                patchLocator(step, {
                                  by: event.target.value as EditorLocator["by"],
                                })
                              }
                            >
                              {LOCATORS.map((locator) => (
                                <option key={locator} value={locator}>
                                  {t(`locator.${locator}` as MessageKey)}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label htmlFor={`step-locator-${step.id}`}>
                              {t("journeys.locatorValue")}
                            </label>
                            <input
                              id={`step-locator-${step.id}`}
                              value={step.locator?.value ?? ""}
                              onChange={(event) =>
                                patchLocator(step, {value: event.target.value})
                              }
                              spellCheck={false}
                              required
                            />
                          </div>
                          <div className="field">
                            <label htmlFor={`step-locator-name-${step.id}`}>
                              {t("journeys.locatorName")}{" "}
                              <span className="muted">({t("common.optional")})</span>
                            </label>
                            <input
                              id={`step-locator-name-${step.id}`}
                              value={step.locator?.name ?? ""}
                              onChange={(event) =>
                                patchLocator(step, {name: event.target.value})
                              }
                            />
                          </div>
                        </>
                      ) : null}

                      {stepUsesValue(step.action) ? (
                        <div className="field">
                          <label htmlFor={`step-value-${step.id}`}>
                            {stepFieldLabel(step.action, t)}
                          </label>
                          {step.action === "press" ? (
                            <select
                              id={`step-value-${step.id}`}
                              value={step.value ?? "Enter"}
                              onChange={(event) => patchStep(step.id, {value: event.target.value})}
                            >
                              {PRESS_KEYS.map((key) => (
                                <option key={key} value={key}>
                                  {key}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id={`step-value-${step.id}`}
                              value={step.value ?? ""}
                              onChange={(event) => patchStep(step.id, {value: event.target.value})}
                              inputMode={step.action === "http" || step.action === "scroll" ? "numeric" : "text"}
                              maxLength={step.action === "http" ? 3 : 512}
                              required
                              spellCheck={false}
                            />
                          )}
                        </div>
                      ) : null}

                      {step.action === "attribute" ? (
                        <div className="field">
                          <label htmlFor={`step-attribute-${step.id}`}>
                            {t("journeys.stepAttribute")}
                          </label>
                          <input
                            id={`step-attribute-${step.id}`}
                            value={step.attribute ?? ""}
                            onChange={(event) => patchStep(step.id, {attribute: event.target.value})}
                            required
                            spellCheck={false}
                          />
                        </div>
                      ) : null}

                      {step.action === "fill" ? (
                        <div className="field">
                          <label htmlFor={`step-secret-${step.id}`}>
                            {t("journeys.stepSecret")}
                          </label>
                          <select
                            id={`step-secret-${step.id}`}
                            value={step.secretId ?? ""}
                            onChange={(event) =>
                              patchStep(step.id, {secretId: event.target.value || undefined})
                            }
                            required
                          >
                            <option value="">{t("journeys.secretOption")}</option>
                            {secrets.map((secret) => (
                              <option key={secret.id} value={secret.id}>
                                {secret.name}
                              </option>
                            ))}
                          </select>
                          <p className="hint">{t("journeys.fillRequiresSecret")}</p>
                        </div>
                      ) : null}
                    </div>
                  </fieldset>
                );
              })}
            </div>
          </Card>
        </fieldset>

        <Notice tone={report.valid ? "ok" : "bad"} title={t("journeys.validation")}>
          {report.valid ? (
            t("journeys.valid")
          ) : (
            <>
              <p>{t("journeys.invalid")}</p>
              <ul className="issue-list">
                {issueMessages.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </>
          )}
        </Notice>

        <div className="editor-actions">
          <div>
            {dirty ? (
              <StatusBadge status="PENDING" label={t("journeys.unsaved")} />
            ) : null}
            <p className="hint">{t("journeys.revisionNote", {revision: journey.revision + 1})}</p>
          </div>
          <div className="form-actions">
            <a className="btn btn-ghost" href={`#/journeys/${encodeURIComponent(journey.id)}`}>
              {t("common.cancel")}
            </a>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={!canWrite || busy || !report.valid || !name.trim()}
            >
              <Icon name="check" />
              {busy ? t("journeys.saving") : t("journeys.save")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
