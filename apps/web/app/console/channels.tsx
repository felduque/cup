"use client";

import {useState, type FormEvent} from "react";
import {
  createChannel,
  testChannel,
  type Channel,
  type ChannelKind,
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
import {statusLabel, useApp} from "./context";

export function ChannelsView() {
  const {
    t,
    tag,
    overview,
    canWrite,
    workspaceId,
    refreshData,
    dataState,
    dataError,
  } = useApp();
  const channels = overview?.channels ?? [];
  const deliveries = overview?.deliveries ?? [];
  const [kind, setKind] = useState<ChannelKind>("SMTP");
  const [target, setTarget] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{tone: "ok" | "bad"; text: string} | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!overview && dataState === "error") {
    return (
      <div className="view">
        <PageHeader title={t("channels.title")} description={t("channels.subtitle")} />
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
    return (
      <div className="view">
        <PageHeader title={t("channels.title")} description={t("channels.subtitle")} />
        <LoadingState label={t("common.loading")} rows={3} />
      </div>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    if (!workspaceId || !target.trim()) {
      setError(t("error.required"));
      return;
    }
    setBusy(true);
    try {
      await createChannel(workspaceId, {
        kind,
        target: target.trim(),
        ...(kind === "TELEGRAM" ? {token: token.trim()} : {}),
      });
      setTarget("");
      setToken("");
      setMessage({tone: "ok", text: t("channels.created")});
      refreshData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function test(channel: Channel) {
    if (!workspaceId) return;
    setTestingId(channel.id);
    setMessage(null);
    setError(null);
    try {
      await testChannel(workspaceId, channel.id);
      setMessage({tone: "ok", text: t("channels.testSent")});
      refreshData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.saveFailed"));
    } finally {
      setTestingId(null);
    }
  }

  const channelName = (id: string) => {
    const channel = channels.find((item) => item.id === id);
    return channel ? `${kindLabel(channel.kind, t)} · ${channel.target}` : id;
  };

  return (
    <div className="view">
      <PageHeader
        eyebrow={t("nav.configure")}
        title={t("channels.title")}
        description={t("channels.subtitle")}
      />
      {!canWrite ? (
        <Notice tone="info" title={t("validation.readOnly")}>
          {t("channels.ownerHint")}
        </Notice>
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {error ? <Notice tone="bad" title={t("error.formInvalid")}>{error}</Notice> : null}

      <div className="split-grid">
        <Card title={t("channels.add")}>
          <form onSubmit={submit}>
            <fieldset disabled={!canWrite || busy}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="channel-kind">{t("channels.kind")}</label>
                  <select
                    id="channel-kind"
                    value={kind}
                    onChange={(event) => {
                      setTarget("");
                      setToken("");
                      setKind(event.target.value as ChannelKind);
                    }}
                  >
                    <option value="SMTP">{t("channels.smtp")}</option>
                    <option value="TELEGRAM">{t("channels.telegram")}</option>
                    <option value="DISCORD">{t("channels.discord")}</option>
                  </select>
                </div>
                <div className="field field-wide">
                  <label htmlFor="channel-target">
                    {kind === "DISCORD" ? t("channels.webhook") : kind === "SMTP" ? t("channels.targetEmail") : t("channels.targetChat")}
                  </label>
                  <input
                    id="channel-target"
                    type={kind === "DISCORD" ? "password" : kind === "SMTP" ? "email" : "text"}
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                    required
                    autoComplete={kind === "DISCORD" ? "new-password" : "off"}
                  />
                  {kind === "DISCORD" && <p className="hint">{t("channels.webhookHint")}</p>}
                </div>
                {kind === "TELEGRAM" && <div className="field field-wide">
                  <label htmlFor="channel-token">{t("channels.token")}</label>
                  <input
                    id="channel-token"
                    type="password"
                    required
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    autoComplete="new-password"
                  />
                  <p className="hint">{t("channels.tokenHint")}</p>
                </div>}
              </div>
              <div className="form-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  <Icon name="plus" />
                  {busy ? t("channels.creating") : t("channels.create")}
                </button>
              </div>
            </fieldset>
          </form>
        </Card>
        <Card title={t("channels.deliveries")} description={t("channels.deliveriesHint")}>
          {deliveries.length === 0 ? (
            <EmptyState compact title={t("channels.noDeliveries")} />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{t("channels.status")}</th>
                    <th scope="col">{t("common.kind")}</th>
                    <th scope="col">{t("channels.channel")}</th>
                    <th scope="col">{t("channels.attempts")}</th>
                    <th scope="col">{t("channels.createdAt")}</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.slice(0, 12).map((delivery) => (
                    <tr key={delivery.id}>
                      <td>
                        <StatusBadge
                          status={delivery.status}
                          label={statusLabel(delivery.status, t)}
                        />
                      </td>
                      <td>{titleCase(delivery.kind)}</td>
                      <td className="mono">{channelName(delivery.channel_id)}</td>
                      <td>{formatNumber(delivery.attempts, tag)}</td>
                      <td className="nowrap">{formatDateTime(delivery.created_at, tag)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <Card title={t("channels.title")}>
        {channels.length === 0 ? (
          <EmptyState
            title={t("channels.noChannels")}
            description={t("channels.notConfigured")}
          />
        ) : (
          <ul className="channel-list">
            {channels.map((channel) => (
              <li key={channel.id} className="channel-item">
                <div>
                  <p className="channel-name">{channel.target}</p>
                  <p className="row-sub">{kindLabel(channel.kind, t)}</p>
                </div>
                <div className="tag-row">
                  <Badge tone={channel.kind === "SMTP" ? "info" : "accent"}>
                    {kindLabel(channel.kind, t)}
                  </Badge>
                  {canWrite ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => test(channel)}
                      disabled={testingId === channel.id}
                    >
                      <Icon name="channels" />
                      {testingId === channel.id ? t("channels.testing") : t("channels.test")}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function kindLabel(kind: string, t: ReturnType<typeof useApp>["t"]): string {
  if (kind === "SMTP") return t("channels.smtp");
  if (kind === "TELEGRAM") return t("channels.telegram");
  if (kind === "DISCORD") return t("channels.discord");
  return titleCase(kind);
}
