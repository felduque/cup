"use client";

import {useEffect, useRef, useState, type FormEvent} from "react";
import {
  createWorkspace,
  inviteMember,
  saveSettings,
  updateProfile,
  type Member,
} from "../lib/api";
import {toDateTimeLocal, toIsoOrNull} from "../lib/format";
import {
  Badge,
  Brand,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  LoadingState,
  Notice,
  PageHeader,
} from "../lib/ui";
import {roleLabel, useApp} from "./context";
import {PreferencesControls} from "./preferences";

function wholeNumber(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

export function WorkspaceSettingsView() {
  const {t, overview, isOwner, workspaceId, refreshData, dataState, dataError} = useApp();
  const workspace = overview?.workspace;
  const [name, setName] = useState(workspace?.name ?? "");
  const [failures, setFailures] = useState(workspace?.failures ?? 2);
  const [recoveries, setRecoveries] = useState(workspace?.recoveries ?? 2);
  const [concurrency, setConcurrency] = useState(workspace?.concurrency ?? 1);
  const [minMinutes, setMinMinutes] = useState(workspace?.min_minutes ?? 5);
  const [muteUntil, setMuteUntil] = useState(toDateTimeLocal(workspace?.mute_until));
  const [maintenanceStart, setMaintenanceStart] = useState(
    toDateTimeLocal(workspace?.maintenance_start),
  );
  const [maintenanceEnd, setMaintenanceEnd] = useState(
    toDateTimeLocal(workspace?.maintenance_end),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{tone: "ok" | "bad"; text: string} | null>(null);
  const syncedWorkspace = useRef<string | null>(null);

  useEffect(() => {
    if (!workspace) return;
    if (syncedWorkspace.current === workspace.id) return;
    syncedWorkspace.current = workspace.id;
    setName(workspace.name);
    setFailures(workspace.failures);
    setRecoveries(workspace.recoveries);
    setConcurrency(workspace.concurrency);
    setMinMinutes(workspace.min_minutes);
    setMuteUntil(toDateTimeLocal(workspace.mute_until));
    setMaintenanceStart(toDateTimeLocal(workspace.maintenance_start));
    setMaintenanceEnd(toDateTimeLocal(workspace.maintenance_end));
  }, [workspace]);

  if (!overview) {
    if (dataState === "error") {
      return (
        <div className="view">
          <PageHeader title={t("workspace.title")} />
          <ErrorState
            title={t(dataError?.key ?? "error.loadFailed")}
            message={dataError?.detail}
            onRetry={refreshData}
            retryLabel={t("common.retry")}
          />
        </div>
      );
    }
    return (
      <div className="view">
        <PageHeader title={t("workspace.title")} description={t("workspace.subtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!workspaceId) {
      setMessage({tone: "bad", text: t("error.workspaceRequired")});
      return;
    }
    setBusy(true);
    try {
      await saveSettings(workspaceId, {
        name: name.trim(),
        failures,
        recoveries,
        concurrency,
        minMinutes,
        muteUntil: toIsoOrNull(muteUntil),
        maintenanceStart: toIsoOrNull(maintenanceStart),
        maintenanceEnd: toIsoOrNull(maintenanceEnd),
      });
      setMessage({tone: "ok", text: t("workspace.saved")});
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
    <div className="view">
      <PageHeader
        eyebrow={t("nav.workspace")}
        title={t("workspace.title")}
        description={t("workspace.subtitle")}
      />
      {!isOwner ? (
        <Notice tone="warn" title={t("validation.readOnly")}>
          {t("workspace.ownerOnly")}
        </Notice>
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <form onSubmit={submit} className="form-card">
        <fieldset disabled={!isOwner || busy}>
          <legend className="visually-hidden">{t("workspace.settingsTitle")}</legend>
          <h2>{t("workspace.settingsTitle")}</h2>
          <p className="hint">{t("workspace.settingsHint")}</p>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="workspace-name">{t("workspace.name")}</label>
              <input
                id="workspace-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-failures">{t("workspace.failures")}</label>
              <input
                id="workspace-failures"
                type="number"
                min={1}
                max={20}
                value={failures}
                onChange={(event) => setFailures(wholeNumber(event.target.value, 2))}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-recoveries">{t("workspace.recoveries")}</label>
              <input
                id="workspace-recoveries"
                type="number"
                min={1}
                max={20}
                value={recoveries}
                onChange={(event) => setRecoveries(wholeNumber(event.target.value, 2))}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-concurrency">{t("workspace.concurrency")}</label>
              <input
                id="workspace-concurrency"
                type="number"
                min={1}
                max={16}
                value={concurrency}
                onChange={(event) => setConcurrency(wholeNumber(event.target.value, 1))}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-min-minutes">{t("workspace.minMinutes")}</label>
              <input
                id="workspace-min-minutes"
                type="number"
                min={1}
                max={1440}
                value={minMinutes}
                onChange={(event) => setMinMinutes(wholeNumber(event.target.value, 5))}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-mute">{t("workspace.muteUntil")}</label>
              <input
                id="workspace-mute"
                type="datetime-local"
                value={muteUntil}
                onChange={(event) => setMuteUntil(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-maintenance-start">{t("workspace.maintenanceStart")}</label>
              <input
                id="workspace-maintenance-start"
                type="datetime-local"
                value={maintenanceStart}
                onChange={(event) => setMaintenanceStart(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="workspace-maintenance-end">{t("workspace.maintenanceEnd")}</label>
              <input
                id="workspace-maintenance-end"
                type="datetime-local"
                value={maintenanceEnd}
                onChange={(event) => setMaintenanceEnd(event.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Icon name="check" />
              {busy ? t("workspace.saving") : t("workspace.save")}
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

export function MembersView() {
  const {t, overview, isOwner, workspaceId, refreshData, dataState, dataError} = useApp();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"ADMIN" | "VIEWER">("VIEWER");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{tone: "ok" | "bad"; text: string} | null>(null);

  if (!overview) {
    return (
      <div className="view">
        <PageHeader title={t("workspace.membersTitle")} description={t("workspace.membersSubtitle")} />
        {dataState === "error" ? (
          <ErrorState
            title={t(dataError?.key ?? "error.loadFailed")}
            message={dataError?.detail}
            onRetry={refreshData}
            retryLabel={t("common.retry")}
          />
        ) : (
          <LoadingState label={t("common.loading")} rows={3} />
        )}
      </div>
    );
  }
  const members = overview.members;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!workspaceId || !email.trim()) {
      setMessage({tone: "bad", text: t("error.required")});
      return;
    }
    setBusy(true);
    try {
      await inviteMember(workspaceId, {email: email.trim(), role});
      setEmail("");
      setMessage({tone: "ok", text: t("workspace.invited")});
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
    <div className="view">
      <PageHeader
        eyebrow={t("nav.workspace")}
        title={t("workspace.membersTitle")}
        description={t("workspace.membersSubtitle")}
      />
      {!isOwner ? (
        <Notice tone="info" title={t("validation.readOnly")}>
          {t("workspace.ownerOnly")}
        </Notice>
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {isOwner ? (
        <Card title={t("workspace.invite")} description={t("workspace.membersHint")}>
          <form onSubmit={submit} className="inline-form">
            <div className="field">
              <label htmlFor="member-email">{t("workspace.emailField")}</label>
              <input
                id="member-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoComplete="off"
              />
            </div>
            <div className="field">
              <label htmlFor="member-role">{t("workspace.roleField")}</label>
              <select
                id="member-role"
                value={role}
                onChange={(event) => setRole(event.target.value as "ADMIN" | "VIEWER")}
              >
                <option value="ADMIN">{t("workspace.roleAdmin")}</option>
                <option value="VIEWER">{t("workspace.roleViewer")}</option>
              </select>
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Icon name="plus" />
              {busy ? t("workspace.inviting") : t("workspace.invite")}
            </button>
          </form>
        </Card>
      ) : null}
      <Card title={t("workspace.membersTitle")}>
        {members.length === 0 ? (
          <EmptyState compact title={t("workspace.noMembers")} />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t("common.email")}</th>
                  <th scope="col">{t("common.role")}</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member: Member) => (
                  <tr key={member.email}>
                    <td>{member.email}</td>
                    <td>
                      <Badge tone={member.role === "OWNER" ? "accent" : "info"}>
                        {roleLabel(member.role, t)}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

export function ProfileView() {
  const {
    t,
    me,
    workspace,
    theme,
    setTheme,
    locale,
    setLocale,
    refreshMe,
    signOut,
    workspaces,
  } = useApp();
  const [name, setName] = useState(me?.user.name ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{tone: "ok" | "bad"; text: string} | null>(null);

  useEffect(() => {
    if (me) setName(me.user.name);
  }, [me]);

  if (!me) return <LoadingState label={t("common.loading")} />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) {
      setMessage({tone: "bad", text: t("error.required")});
      return;
    }
    setBusy(true);
    try {
      await updateProfile(name.trim());
      await refreshMe();
      setMessage({tone: "ok", text: t("workspace.profileSaved")});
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
    <div className="view">
      <PageHeader
        eyebrow={t("nav.profile")}
        title={t("workspace.profileTitle")}
        description={t("workspace.profileSubtitle")}
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void signOut()}>
            <Icon name="x" />
            {t("common.signOut")}
          </button>
        }
      />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <div className="split-grid">
        <Card title={t("workspace.profileTitle")}>
          <div className="profile-head">
            <span className="avatar" aria-hidden="true">
              {me.user.name.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <p className="profile-name">{me.user.name}</p>
              <p className="row-sub">{me.user.email}</p>
            </div>
          </div>
          <form onSubmit={submit}>
            <fieldset disabled={busy}>
              <div className="field">
                <label htmlFor="profile-name">{t("workspace.displayName")}</label>
                <input
                  id="profile-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  maxLength={200}
                />
              </div>
              <div className="field">
                <label htmlFor="profile-email">{t("common.email")}</label>
                <input id="profile-email" value={me.user.email} readOnly disabled />
                <p className="hint">{t("workspace.emailReadOnly")}</p>
              </div>
              <div className="form-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  <Icon name="check" />
                  {busy ? t("workspace.updatingProfile") : t("workspace.updateProfile")}
                </button>
              </div>
            </fieldset>
          </form>
        </Card>
        <Card title={t("prefs.title")} description={t("prefs.saved")}>
          <fieldset className="prefs-group">
            <legend>{t("prefs.theme")}</legend>
            <label className="check-row">
              <input
                type="radio"
                name="theme-preference"
                checked={theme === "light"}
                onChange={() => setTheme("light")}
              />
              <span>{t("prefs.themeLight")}</span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name="theme-preference"
                checked={theme === "dark"}
                onChange={() => setTheme("dark")}
              />
              <span>{t("prefs.themeDark")}</span>
            </label>
          </fieldset>
          <fieldset className="prefs-group">
            <legend>{t("prefs.language")}</legend>
            <label className="check-row">
              <input
                type="radio"
                name="locale-preference"
                checked={locale === "en"}
                onChange={() => setLocale("en")}
              />
              <span>{t("prefs.langEnglish")}</span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name="locale-preference"
                checked={locale === "es"}
                onChange={() => setLocale("es")}
              />
              <span>{t("prefs.langSpanish")}</span>
            </label>
          </fieldset>
          <div className="preferences-row">
            <PreferencesControls />
          </div>
        </Card>
      </div>
      <Card title={t("workspace.memberships")}>
        <ul className="membership-list">
          {workspaces.map((membership) => (
            <li key={membership.id}>
              <div>
                <p>{membership.name}</p>
                <p className="row-sub">
                  {membership.id === workspace?.id ? t("nav.workspaceSelector") : null}
                </p>
              </div>
              <Badge tone={membership.role === "OWNER" ? "accent" : "info"}>
                {roleLabel(membership.role, t)}
              </Badge>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export function CreateWorkspaceForm() {
  const {t, refreshMe, selectWorkspace, navigate} = useApp();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError(t("error.required"));
      return;
    }
    setBusy(true);
    try {
      const result = await createWorkspace(name.trim());
      await refreshMe();
      selectWorkspace(result.id);
      navigate("dashboard");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <div className="field">
        <label htmlFor="create-workspace-name">{t("workspace.name")}</label>
        <input
          id="create-workspace-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={200}
        />
      </div>
      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Icon name="plus" />
          {busy ? t("workspace.creating") : t("workspace.create")}
        </button>
      </div>
    </form>
  );
}

export function OnboardingEmpty() {
  const {t, signOut} = useApp();
  return (
    <div className="standalone">
      <header className="standalone-bar">
        <Brand name={t("app.name")} tagline={t("app.tagline")} />
        <PreferencesControls />
      </header>
      <main className="standalone-main">
        <div className="auth-card">
          <p className="eyebrow">{t("nav.onboarding")}</p>
          <h1>{t("workspace.createTitle")}</h1>
          <p className="muted">{t("workspace.createBody")}</p>
          <CreateWorkspaceForm />
          <p className="hint">{t("workspace.switchHint")}</p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => void signOut()}
            >
              <Icon name="x" />
              {t("common.signOut")}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export function OnboardingView() {
  const {t, overview, canWrite, workspace} = useApp();
  if (!overview) return <LoadingState label={t("common.loading")} />;

  const steps = [
    {
      title: t("workspace.stepWorkspace"),
      done: true,
      href: "#/workspace",
      action: t("nav.settings"),
    },
    {
      title: t("workspace.stepStore"),
      done: overview.stores.length > 0,
      href: "#/stores/new",
      action: t("workspace.goStores"),
    },
    {
      title: t("workspace.stepJourney"),
      done: overview.journeys.length > 0,
      href: overview.stores.length > 0 ? "#/journeys/new" : "#/stores/new",
      action: t("workspace.goJourneys"),
    },
    {
      title: t("workspace.stepChannel"),
      done: overview.channels.length > 0,
      href: "#/channels",
      action: t("workspace.goChannels"),
    },
    {
      title: t("workspace.stepRun"),
      done: overview.runs.some((run) => run.kind === "manual"),
      href: "#/journeys",
      action: t("workspace.goJourneys"),
    },
  ];
  const done = steps.filter((step) => step.done).length;
  const progress = Math.round((done / steps.length) * 100);

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.onboarding")}
        title={t("workspace.onboardingTitle")}
        description={t("workspace.onboardingSubtitle")}
        actions={
          workspace ? (
            <Badge tone="accent">{roleLabel(workspace.role, t)}</Badge>
          ) : null
        }
      />
      <Card>
        <div className="progress-head">
          <strong>{t("workspace.progress", {done, total: steps.length})}</strong>
          <span>{progress}%</span>
        </div>
        <div className="progress-track" aria-hidden="true">
          <span style={{width: `${progress}%`}} />
        </div>
        <ol className="onboarding-list">
          {steps.map((step) => (
            <li key={step.title} className={step.done ? "is-done" : ""}>
              <span className="onboarding-check" aria-hidden="true">
                {step.done ? <Icon name="check" /> : null}
              </span>
              <div>
                <p>{step.title}</p>
                <p className="row-sub">
                  {step.done ? t("workspace.stepComplete") : step.action}
                </p>
              </div>
              <a className="btn btn-ghost btn-small" href={step.href}>
                {step.done ? t("common.view") : step.action}
                <Icon name="arrowRight" />
              </a>
            </li>
          ))}
        </ol>
      </Card>
      {done === steps.length ? (
        <Notice tone="ok" title={t("workspace.stepComplete")}>
          {t("workspace.onboardingSubtitle")}
        </Notice>
      ) : null}
      {!canWrite ? (
        <Notice tone="info" title={t("validation.readOnly")}>
          {t("error.accessDenied")}
        </Notice>
      ) : null}
    </div>
  );
}
