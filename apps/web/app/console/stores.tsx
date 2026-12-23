"use client";

import {useEffect, useRef, useState, type FormEvent} from "react";
import {
  archiveStore,
  saveStore,
  verifyDomain,
  type Environment,
  type Store,
  type StoreInput,
} from "../lib/api";
import {hostname, isAllowedOrigin, splitLines, titleCase} from "../lib/format";
import {
  Badge,
  Card,
  CopyButton,
  EmptyState,
  ErrorState,
  Icon,
  LoadingState,
  Notice,
  PageHeader,
  StatusBadge,
} from "../lib/ui";
import {useApp} from "./context";

function isStoreUrl(value: string, environment: Environment): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:") return true;
    return environment === "staging" && parsed.origin === "http://127.0.0.1:4319";
  } catch {
    return false;
  }
}

function storeOrigins(store: Store): {origins: string; assets: string} {
  const primary = (() => {
    try {
      return new URL(store.url).origin;
    } catch {
      return "";
    }
  })();
  const origins: string[] = [];
  const assets: string[] = [];
  for (const domain of store.domains) {
    if (domain.origin === primary) continue;
    if (domain.kind.toLowerCase().includes("asset")) assets.push(domain.origin);
    else origins.push(domain.origin);
  }
  return {origins: origins.join("\n"), assets: assets.join("\n")};
}

export function StoresView() {
  const {t, overview, canWrite, dataState, dataError, refreshData} = useApp();

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("stores.title")} description={t("stores.subtitle")} />
        <ErrorState
          title={t(dataError?.key ?? "error.loadFailed")}
          message={dataError?.detail}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  const stores = overview?.stores ?? [];
  const journeys = overview?.journeys ?? [];

  if (!overview) {
    return (
      <div className="view">
        <PageHeader title={t("stores.title")} description={t("stores.subtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.configure")}
        title={t("stores.title")}
        description={t("stores.subtitle")}
        actions={
          canWrite ? (
            <a className="btn btn-primary" href="#/stores/new">
              <Icon name="plus" />
              {t("stores.new")}
            </a>
          ) : null
        }
      />
      {stores.length === 0 ? (
        <Card>
          <EmptyState
            title={t("stores.emptyTitle")}
            description={t("stores.emptyBody")}
            actions={
              canWrite ? (
                <a className="btn btn-primary" href="#/stores/new">
                  <Icon name="plus" />
                  {t("stores.new")}
                </a>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          <p className="list-meta">{t("stores.count", {count: stores.length})}</p>
          <div className="store-grid">
            {stores.map((store) => {
              const verified = store.domains.filter((domain) => domain.verified).length;
              const storeJourneys = journeys.filter((journey) => journey.store_id === store.id);
              return (
                <article className="store-card" key={store.id}>
                  <div className="store-card-head">
                    <div>
                      <h2>
                        <a href={`#/stores/${encodeURIComponent(store.id)}`}>{store.name}</a>
                      </h2>
                      <p className="mono muted">{store.url}</p>
                    </div>
                    <Badge tone={store.environment === "production" ? "accent" : "info"}>
                      {store.environment === "production"
                        ? t("stores.environmentProduction")
                        : t("stores.environmentStaging")}
                    </Badge>
                  </div>
                  <div className="tag-row">
                    <StatusBadge
                      status={store.active ? "ACTIVE" : "INACTIVE"}
                      label={store.active ? t("common.active") : t("common.inactive")}
                    />
                    <span className="tag">
                      <Icon name="shield" />
                      {verified}/{store.domains.length} {t("stores.domains").toLowerCase()}
                    </span>
                    <span className="tag">
                      <Icon name="journeys" />
                      {t("stores.journeysCount", {count: storeJourneys.length})}
                    </span>
                  </div>
                  <div className="card-foot">
                    <a className="btn btn-ghost btn-small" href={`#/stores/${encodeURIComponent(store.id)}`}>
                      {t("stores.view")}
                      <Icon name="arrowRight" />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function StoreFormView({storeId}: {storeId?: string}) {
  const {
    t,
    overview,
    canWrite,
    refreshData,
    navigate,
    dataState,
    dataError,
    workspaceId,
  } = useApp();
  const existing = storeId ? overview?.stores.find((store) => store.id === storeId) : undefined;
  const initialOrigins = existing ? storeOrigins(existing) : {origins: "", assets: ""};
  const [name, setName] = useState(existing?.name ?? "");
  const [url, setUrl] = useState(existing?.url ?? "https://");
  const [timezone, setTimezone] = useState(existing?.timezone ?? "UTC");
  const [environment, setEnvironment] = useState<Environment>(existing?.environment ?? "production");
  const [active, setActive] = useState(existing?.active ?? true);
  const [origins, setOrigins] = useState(initialOrigins.origins);
  const [assets, setAssets] = useState(initialOrigins.assets);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [domainNotice, setDomainNotice] = useState<{tone: "ok" | "bad"; message: string} | null>(
    null,
  );
  const syncedStore = useRef<string | null>(null);

  useEffect(() => {
    if (!existing || existing.id !== storeId) return;
    if (syncedStore.current === existing.id) return;
    syncedStore.current = existing.id;
    setName(existing.name);
    setUrl(existing.url);
    setTimezone(existing.timezone);
    setEnvironment(existing.environment);
    setActive(existing.active);
    const next = storeOrigins(existing);
    setOrigins(next.origins);
    setAssets(next.assets);
  }, [existing, storeId]);

  if (storeId && !existing) {
    if (dataState === "loading" || dataState === "idle") {
      return (
        <div className="view">
          <PageHeader title={t("stores.titleEdit")} />
          <LoadingState label={t("common.loading")} rows={3} />
        </div>
      );
    }
    return (
      <div className="view">
        <PageHeader title={t("stores.titleEdit")} />
        <ErrorState
          title={t("stores.notFound")}
          message={dataError ? t(dataError.key) : undefined}
          onRetry={refreshData}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setFormError(null);
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !trimmedUrl) {
      setFormError(t("error.required"));
      return;
    }
    if (!workspaceId) {
      setFormError(t("error.workspaceRequired"));
      return;
    }
    if (!isStoreUrl(trimmedUrl, environment)) {
      setFormError(t("stores.invalidOrigin"));
      return;
    }
    const originList = splitLines(origins);
    const assetList = splitLines(assets);
    if (
      originList.some((origin) => !isAllowedOrigin(origin, environment)) ||
      assetList.some((origin) => !isAllowedOrigin(origin, environment))
    ) {
      setFormError(t("stores.invalidOrigin"));
      return;
    }
    setBusy(true);
    try {
      const input: StoreInput = {
        name: trimmedName,
        url: trimmedUrl,
        timezone: timezone.trim() || "UTC",
        environment,
        active,
        origins: originList,
        assets: assetList,
      };
      if (storeId) {
        await saveStore(workspaceId, storeId, input);
        refreshData();
        setSaved(true);
      } else {
        const result = await saveStore(workspaceId, null, input);
        refreshData();
        if ("id" in result) navigate(`stores/${result.id}`);
        else navigate("stores");
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!storeId || !workspaceId) return;
    setBusy(true);
    try {
      await archiveStore(workspaceId, storeId);
      refreshData();
      navigate("stores");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function verify(domainId: string) {
    if (!workspaceId) return;
    setDomainNotice(null);
    try {
      await verifyDomain(workspaceId, domainId);
      refreshData();
      setDomainNotice({tone: "ok", message: t("stores.domainVerified")});
    } catch (error) {
      setDomainNotice({
        tone: "bad",
        message: error instanceof Error ? error.message : t("error.saveFailed"),
      });
    }
  }

  const title = storeId ? t("stores.titleEdit") : t("stores.titleCreate");
  const description = storeId ? t("stores.subtitleEdit") : t("stores.subtitleCreate");

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.stores")}
        title={title}
        description={description}
        actions={
          <a className="btn btn-ghost" href="#/stores">
            <Icon name="chevronLeft" />
            {t("common.back")}
          </a>
        }
      />
      {!canWrite ? (
        <Notice tone="warn" title={t("validation.readOnly")}>
          {t("error.accessDenied")}
        </Notice>
      ) : null}
      {saved ? <Notice tone="ok">{t("stores.saved")}</Notice> : null}
      {formError ? <Notice tone="bad" title={t("error.formInvalid")}>{formError}</Notice> : null}
      <form onSubmit={submit} className="form-card">
        <fieldset disabled={!canWrite || busy}>
          <legend className="visually-hidden">{title}</legend>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="store-name">{t("stores.name")}</label>
              <input
                id="store-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
              />
            </div>
            <div className="field">
              <label htmlFor="store-environment">{t("stores.environment")}</label>
              <select
                id="store-environment"
                value={environment}
                onChange={(event) => setEnvironment(event.target.value as Environment)}
              >
                <option value="production">{t("stores.environmentProduction")}</option>
                <option value="staging">{t("stores.environmentStaging")}</option>
              </select>
            </div>
            <div className="field field-wide">
              <label htmlFor="store-url">{t("stores.url")}</label>
              <input
                id="store-url"
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                required
                spellCheck={false}
              />
              <p className="hint">{t("stores.subtitleCreate")}</p>
            </div>
            <div className="field">
              <label htmlFor="store-timezone">{t("stores.timezone")}</label>
              <input
                id="store-timezone"
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
                list="timezones"
                required
              />
              <datalist id="timezones">
                <option value="UTC" />
                <option value="Europe/Madrid" />
                <option value="Europe/London" />
                <option value="America/New_York" />
                <option value="America/Chicago" />
                <option value="America/Los_Angeles" />
                <option value="America/Mexico_City" />
                <option value="America/Bogota" />
                <option value="America/Sao_Paulo" />
                <option value="Asia/Tokyo" />
              </datalist>
            </div>
            <div className="field field-check">
              <label className="check-row" htmlFor="store-active">
                <input
                  id="store-active"
                  type="checkbox"
                  checked={active}
                  onChange={(event) => setActive(event.target.checked)}
                />
                <span>{t("stores.active")}</span>
              </label>
            </div>
            <div className="field">
              <label htmlFor="store-origins">{t("stores.additionalOrigins")}</label>
              <textarea
                id="store-origins"
                rows={3}
                value={origins}
                onChange={(event) => setOrigins(event.target.value)}
                placeholder="https://checkout.example.com"
                spellCheck={false}
              />
              <p className="hint">{t("stores.additionalOriginsHint")}</p>
            </div>
            <div className="field">
              <label htmlFor="store-assets">{t("stores.assetOrigins")}</label>
              <textarea
                id="store-assets"
                rows={3}
                value={assets}
                onChange={(event) => setAssets(event.target.value)}
                placeholder="https://assets.example.com"
                spellCheck={false}
              />
              <p className="hint">{t("stores.assetOriginsHint")}</p>
            </div>
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Icon name="check" />
              {busy
                ? storeId
                  ? t("stores.saving")
                  : t("stores.creating")
                : t("stores.save")}
            </button>
            {storeId ? (
              <button
                type="button"
                className="btn btn-danger btn-ghost"
                onClick={() => setConfirmArchive(true)}
                disabled={busy}
              >
                <Icon name="alert" />
                {t("stores.archive")}
              </button>
            ) : null}
          </div>
        </fieldset>
      </form>

      {confirmArchive && storeId ? (
        <Card title={t("stores.archiveConfirmTitle")}>
          <p className="muted">{t("stores.archiveConfirmBody")}</p>
          <div className="form-actions">
            <button type="button" className="btn btn-danger" onClick={archive} disabled={busy}>
              {t("common.confirmArchive")}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmArchive(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </Card>
      ) : null}

      {existing && storeId ? (
        <>
          <Card
            title={t("stores.domainTitle")}
            description={t("stores.domainHint")}
          >
            {domainNotice ? (
              <Notice tone={domainNotice.tone}>{domainNotice.message}</Notice>
            ) : null}
            {existing.domains.length === 0 ? (
              <EmptyState compact title={t("stores.noDomains")} />
            ) : (
              <ul className="domain-list">
                {existing.domains.map((domain) => {
                  const record = `_crp.${hostname(domain.origin)} TXT ${domain.token}`;
                  return (
                    <li key={domain.id} className="domain-item">
                      <div className="domain-head">
                        <div>
                          <p className="mono">{domain.origin}</p>
                          <p className="row-sub">
                            {domain.verified ? t("common.verified") : t("stores.pending")} ·{" "}
                            {titleCase(domain.kind)}
                          </p>
                        </div>
                        <div className="tag-row">
                          <StatusBadge
                            status={domain.verified ? "VERIFIED" : "PENDING"}
                            label={domain.verified ? t("common.verified") : t("stores.pending")}
                          />
                          {!domain.verified && canWrite ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-small"
                              onClick={() => verify(domain.id)}
                            >
                              <Icon name="shield" />
                              {t("stores.verify")}
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {!domain.verified ? (
                        <div className="domain-proof">
                          <div>
                            <p className="field-label">{t("stores.dnsRecord")}</p>
                            <code className="code-block">{record}</code>
                          </div>
                          <div className="tag-row">
                            <CopyButton
                              value={record}
                              label={t("common.copy")}
                              copiedLabel={t("common.copied")}
                            />
                          </div>
                          <p className="hint">
                            {t("stores.localFile")}: {t("stores.localFileHint")}
                          </p>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card title={t("stores.overview")}>
            <div className="summary-grid">
              <div>
                <p className="field-label">{t("stores.journeysCount", {
                  count: overview?.journeys.filter((journey) => journey.store_id === storeId).length ?? 0,
                })}</p>
                <a className="btn btn-ghost btn-small" href="#/journeys">
                  {t("nav.journeys")}
                  <Icon name="arrowRight" />
                </a>
              </div>
              <div>
                <p className="field-label">{t("stores.originsCount", {
                  count: existing.domains.length,
                })}</p>
                <p className="muted">{t("stores.baseUrl")}: {existing.url}</p>
                <p className="muted">{t("common.timezone")}: {existing.timezone}</p>
              </div>
              <div>
                <p className="field-label">{t("common.status")}</p>
                <StatusBadge
                  status={existing.active ? "ACTIVE" : "INACTIVE"}
                  label={existing.active ? t("common.active") : t("common.inactive")}
                />
              </div>
            </div>
            <p className="hint">
              {existing.domains.filter((domain) => domain.verified).length > 0
                ? t("stores.domainVerified")
                : t("stores.domainHint")}
            </p>
          </Card>
        </>
      ) : null}
    </div>
  );
}
