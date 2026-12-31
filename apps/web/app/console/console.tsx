"use client";

import {useEffect, useState, type ReactNode} from "react";
import type {MessageKey} from "../lib/i18n";
import {isAuthRoute, parseRoute, type Route, type RouteName} from "../lib/router";
import {Badge, Brand, ErrorState, Icon, LoadingState, type IconName} from "../lib/ui";
import {
  LoginView,
  LogoutView,
  RegisterView,
  ResetPasswordView,
  ResetRequestView,
} from "./auth";
import {ChannelsView} from "./channels";
import {AppProvider, roleLabel, useApp} from "./context";
import {DashboardView} from "./dashboard";
import {IncidentDetailView, IncidentsView} from "./incidents";
import {JourneyEditorView} from "./journey-editor";
import {
  JourneyCreateView,
  JourneyDetailView,
  JourneysView,
  SecretsView,
} from "./journeys";
import {PreferencesControls} from "./preferences";
import {RunDetailView, RunsView} from "./runs";
import {StoreFormView, StoresView} from "./stores";
import {
  MembersView,
  OnboardingEmpty,
  OnboardingView,
  ProfileView,
  WorkspaceSettingsView,
} from "./workspace";

export default function Console() {
  return (
    <AppProvider>
      <ConsoleRouter />
    </AppProvider>
  );
}

function ConsoleRouter() {
  const {
    t,
    me,
    sessionState,
    meError,
    workspaces,
    refreshMe,
    navigate,
  } = useApp();
  const [route, setRoute] = useState<Route | null>(null);

  useEffect(() => {
    const sync = () => setRoute(parseRoute(window.location.hash, window.location.search));
    sync();
    const onHashChange = () => {
      sync();
      window.scrollTo({top: 0, behavior: "auto"});
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!route) return;
    const title = titleForRoute(route, t);
    document.title = title ? `${title} · ${t("app.name")}` : t("app.name");
  }, [route, t]);

  useEffect(() => {
    if (!route || sessionState !== "ready" || !me) return;
    if (workspaces.length > 0 && isAuthRoute(route)) {
      navigate("dashboard");
    }
  }, [sessionState, me, workspaces.length, route, navigate]);

  if (sessionState === "loading") return <Splash />;

  if (!route) return <Splash />;

  if (sessionState === "error") {
    return (
      <Standalone>
        <ErrorState
          title={t(meError?.key ?? "error.loadFailed")}
          message={meError?.detail}
          onRetry={() => void refreshMe()}
          retryLabel={t("common.retry")}
        />
      </Standalone>
    );
  }

  if (sessionState === "anonymous") {
    switch (route.name) {
      case "register":
        return <RegisterView />;
      case "reset":
        return <ResetRequestView />;
      case "reset-password":
        return <ResetPasswordView token={route.token} />;
      default:
        return <LoginView />;
    }
  }

  if (!me) return <Splash />;

  if (route.name === "logout") {
    return <LogoutView />;
  }

  if (me.workspaces.length === 0) {
    return <OnboardingEmpty />;
  }

  if (isAuthRoute(route)) return <Splash />;

  return (
    <AppShell route={route}>
      <ViewForRoute route={route} />
    </AppShell>
  );
}

function ViewForRoute({route}: {route: Route}) {
  switch (route.name) {
    case "dashboard":
      return <DashboardView />;
    case "stores":
      return <StoresView />;
    case "store-new":
      return <StoreFormView />;
    case "store":
      return <StoreFormView storeId={route.id} />;
    case "journeys":
      return <JourneysView />;
    case "journey-new":
      return <JourneyCreateView />;
    case "journey":
      return route.id ? <JourneyDetailView journeyId={route.id} /> : <JourneysView />;
    case "journey-edit":
      return route.id ? <JourneyEditorView journeyId={route.id} /> : <JourneysView />;
    case "runs":
      return <RunsView />;
    case "run":
      return route.id ? <RunDetailView runId={route.id} /> : <RunsView />;
    case "incidents":
      return <IncidentsView />;
    case "incident":
      return route.id ? <IncidentDetailView incidentId={route.id} /> : <IncidentsView />;
    case "channels":
      return <ChannelsView />;
    case "secrets":
      return <SecretsView />;
    case "workspace":
      return <WorkspaceSettingsView />;
    case "members":
      return <MembersView />;
    case "profile":
      return <ProfileView />;
    case "onboarding":
      return <OnboardingView />;
    default:
      return <UnknownView />;
  }
}

type NavItem = {
  label: MessageKey;
  href: string;
  icon: IconName;
  matches: RouteName[];
};

const NAV_GROUPS: Array<{label: MessageKey; items: NavItem[]}> = [
  {
    label: "nav.observe",
    items: [
      {label: "nav.overview", href: "#/dashboard", icon: "overview", matches: ["dashboard"]},
      {label: "nav.runs", href: "#/runs", icon: "runs", matches: ["runs", "run"]},
      {
        label: "nav.incidents",
        href: "#/incidents",
        icon: "incidents",
        matches: ["incidents", "incident"],
      },
    ],
  },
  {
    label: "nav.configure",
    items: [
      {
        label: "nav.stores",
        href: "#/stores",
        icon: "stores",
        matches: ["stores", "store", "store-new"],
      },
      {
        label: "nav.journeys",
        href: "#/journeys",
        icon: "journeys",
        matches: ["journeys", "journey", "journey-new", "journey-edit"],
      },
      {label: "nav.secrets", href: "#/secrets", icon: "secrets", matches: ["secrets"]},
      {label: "nav.channels", href: "#/channels", icon: "channels", matches: ["channels"]},
    ],
  },
  {
    label: "nav.workspace",
    items: [
      {
        label: "nav.settings",
        href: "#/workspace",
        icon: "settings",
        matches: ["workspace"],
      },
      {label: "nav.members", href: "#/members", icon: "members", matches: ["members"]},
      {
        label: "nav.onboarding",
        href: "#/onboarding",
        icon: "onboarding",
        matches: ["onboarding"],
      },
      {label: "nav.profile", href: "#/profile", icon: "profile", matches: ["profile"]},
    ],
  },
];

function AppShell({route, children}: {route: Route; children: ReactNode}) {
  const {
    t,
    me,
    workspaces,
    workspace,
    workspaceId,
    selectWorkspace,
    navigate,
    overview,
    signOut,
  } = useApp();
  const openIncidents = overview?.metrics.workspace_open_incidents ?? 0;
  const active = new Set<RouteName>([route.name]);

  if (!workspace) return <OnboardingEmpty />;

  return (
    <div className="app-shell">
      <button
        type="button"
        className="skip-link"
        onClick={() => document.getElementById("main")?.focus()}
      >
        {t("app.skip")}
      </button>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <a href="#/dashboard" aria-label={t("app.name")}>
            <Brand name={t("app.name")} />
          </a>
        </div>
        <div className="workspace-switcher">
          <label htmlFor="workspace-select">{t("nav.workspaceSelector")}</label>
          <select
            id="workspace-select"
            value={workspaceId ?? ""}
            onChange={(event) => {
              selectWorkspace(event.target.value);
              navigate("dashboard");
            }}
          >
            {workspaces.map((membership) => (
              <option key={membership.id} value={membership.id}>
                {membership.name}
              </option>
            ))}
          </select>
          <Badge tone={workspace.role === "OWNER" ? "accent" : "info"}>
            {roleLabel(workspace.role, t)}
          </Badge>
        </div>
        <nav className="sidebar-nav" aria-label={t("nav.menu")}>
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-label">{t(group.label)}</p>
              <ul>
                {group.items.map((item) => {
                  const isActive = item.matches.some((name) => active.has(name));
                  return (
                    <li key={item.href}>
                      <a
                        className={`nav-link ${isActive ? "is-active" : ""}`.trim()}
                        href={item.href}
                        aria-current={isActive ? "page" : undefined}
                      >
                        <Icon name={item.icon} />
                        <span>{t(item.label)}</span>
                        {item.label === "nav.incidents" && openIncidents > 0 ? (
                          <span className="nav-count" title={t("incidents.workspaceCount")}>{openIncidents}</span>
                        ) : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          {me ? (
            <a className="user-block" href="#/profile">
              <span className="avatar" aria-hidden="true">
                {me.user.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="user-copy">
                <span className="user-name">{me.user.name}</span>
                <span className="user-email">{me.user.email}</span>
              </span>
            </a>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-small sign-out"
            onClick={() => void signOut()}
          >
            <Icon name="x" />
            {t("common.signOut")}
          </button>
        </div>
      </aside>
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-workspace">
            <span className="topbar-label">{t("nav.workspace")}</span>
            <strong>{workspace.name}</strong>
          </div>
          <div className="topbar-actions">
            <PreferencesControls />
          </div>
        </header>
        <main id="main" tabIndex={-1} className="main-content">
          {children}
        </main>
      </div>
    </div>
  );
}

function Standalone({children}: {children: ReactNode}) {
  const {t} = useApp();
  return (
    <div className="standalone">
      <header className="standalone-bar">
        <Brand name={t("app.name")} tagline={t("app.tagline")} />
        <PreferencesControls />
      </header>
      <main className="standalone-main">{children}</main>
    </div>
  );
}

function Splash() {
  const {t} = useApp();
  return (
    <Standalone>
      <LoadingState label={t("common.loading")} rows={2} />
    </Standalone>
  );
}

function UnknownView() {
  const {t} = useApp();
  return (
    <div className="view">
      <ErrorState
        title={t("error.notFound")}
        message={t("error.retryHint")}
      />
      <a className="btn btn-secondary" href="#/dashboard">
        {t("nav.overview")}
      </a>
    </div>
  );
}

function titleForRoute(route: Route, t: ReturnType<typeof useApp>["t"]): string {
  switch (route.name) {
    case "dashboard":
      return t("dashboard.title");
    case "stores":
    case "store":
    case "store-new":
      return t("stores.title");
    case "journeys":
    case "journey":
    case "journey-new":
      return t("journeys.title");
    case "journey-edit":
      return t("journeys.editorTitle");
    case "runs":
    case "run":
      return t("runs.title");
    case "incidents":
    case "incident":
      return t("incidents.title");
    case "channels":
      return t("channels.title");
    case "secrets":
      return t("common.secrets");
    case "workspace":
      return t("workspace.title");
    case "members":
      return t("workspace.membersTitle");
    case "profile":
      return t("workspace.profileTitle");
    case "onboarding":
      return t("workspace.onboardingTitle");
    case "login":
      return t("auth.signInTitle");
    case "register":
      return t("auth.registerTitle");
    case "reset":
      return t("auth.resetTitle");
    case "reset-password":
      return t("auth.resetPasswordTitle");
    case "logout":
      return t("auth.logoutTitle");
    default:
      return t("error.notFound");
  }
}
