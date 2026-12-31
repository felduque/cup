"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  defaultFilters,
  me as fetchMe,
  overview as fetchOverview,
  signOut as apiSignOut,
  type Me,
  type Overview,
  type OverviewFilters,
  type Role,
  type WorkspaceMembership,
} from "../lib/api";
import {translate, type Locale, type MessageKey, type Translator} from "../lib/i18n";

export type Theme = "light" | "dark";
export type SessionState = "loading" | "anonymous" | "ready" | "error";
export type DataState = "idle" | "loading" | "ready" | "error";
export type UiError = {key: MessageKey; detail?: string};

type AppValue = {
  me: Me | null;
  sessionState: SessionState;
  meError: UiError | null;
  workspaces: WorkspaceMembership[];
  workspace: WorkspaceMembership | null;
  workspaceId: string | null;
  role: Role | null;
  canWrite: boolean;
  isOwner: boolean;
  overview: Overview | null;
  dataState: DataState;
  dataError: UiError | null;
  filters: OverviewFilters;
  setFilters: (patch: Partial<OverviewFilters>) => void;
  resetFilters: () => void;
  refreshData: () => void;
  invalidateOverview: () => void;
  refreshMe: () => Promise<Me | null>;
  selectWorkspace: (id: string) => void;
  signOut: () => Promise<void>;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  tag: string;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  t: Translator;
  navigate: (to: string) => void;
};

const AppContext = createContext<AppValue | null>(null);

const WORKSPACE_KEY = "crp.workspace";
const THEME_KEY = "crp.theme";
const LOCALE_KEY = "crp.locale";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preferences remain in memory when storage is unavailable.
  }
}

function errorDetail(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

export function AppProvider({children}: {children: ReactNode}) {
  const [me, setMe] = useState<Me | null>(null);
  const [sessionState, setSessionState] = useState<SessionState>("loading");
  const [meError, setMeError] = useState<UiError | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [dataState, setDataState] = useState<DataState>("idle");
  const [dataError, setDataError] = useState<UiError | null>(null);
  const [filters, setFiltersState] = useState<OverviewFilters>(defaultFilters);
  const [refreshTick, setRefreshTick] = useState(0);
  const [locale, setLocaleState] = useState<Locale>("en");
  const [localeReady, setLocaleReady] = useState(false);
  const [theme, setThemeState] = useState<Theme>("light");
  const [themeReady, setThemeReady] = useState(false);

  const refreshMe = useCallback(async (): Promise<Me | null> => {
    setMeError(null);
    try {
      const data = await fetchMe();
      setMe(data);
      setSessionState("ready");
      return data;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setSessionState("anonymous");
        return null;
      }
      setMe(null);
      setSessionState("error");
      setMeError({key: "error.loadFailed", detail: errorDetail(error)});
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const workspaces = me?.workspaces ?? [];

  useEffect(() => {
    if (!me) {
      setWorkspaceId(null);
      return;
    }
    const stored = read(WORKSPACE_KEY);
    const stillValid = workspaceId
      ? me.workspaces.some((workspace) => workspace.id === workspaceId)
      : false;
    const storedValid = stored ? me.workspaces.some((workspace) => workspace.id === stored) : false;
    const next = stillValid
      ? workspaceId
      : storedValid
        ? stored
        : (me.workspaces[0]?.id ?? null);
    if (next !== workspaceId) setWorkspaceId(next);
    if (next) write(WORKSPACE_KEY, next);
  }, [me, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick is an explicit refetch trigger
  useEffect(() => {
    if (!workspaceId || sessionState !== "ready") {
      setOverview(null);
      setDataState("idle");
      return;
    }
    const controller = new AbortController();
    let active = true;
    setDataState("loading");
    setDataError(null);
    fetchOverview(workspaceId, filters, controller.signal)
      .then((data) => {
        if (!active) return;
        setOverview(data);
        setDataState("ready");
      })
      .catch((error: unknown) => {
        if (!active || (error instanceof DOMException && error.name === "AbortError")) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          setSessionState("anonymous");
          setOverview(null);
          setDataState("idle");
          return;
        }
        setDataState("error");
        setDataError({
          key:
            error instanceof ApiError && error.status === 403
              ? "workspace.accessDenied"
              : "error.loadFailed",
          detail: errorDetail(error),
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [workspaceId, filters, refreshTick, sessionState]);

  useEffect(() => {
    const stored = read(THEME_KEY);
    if (stored === "light" || stored === "dark") {
      setThemeState(stored);
    } else if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
      setThemeState("dark");
    }
    setThemeReady(true);
  }, []);

  useEffect(() => {
    if (!themeReady) return;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    write(THEME_KEY, theme);
  }, [theme, themeReady]);

  useEffect(() => {
    const stored = read(LOCALE_KEY);
    if (stored === "en" || stored === "es") setLocaleState(stored);
    setLocaleReady(true);
  }, []);

  useEffect(() => {
    if (!localeReady) return;
    document.documentElement.lang = locale;
    write(LOCALE_KEY, locale);
  }, [locale, localeReady]);

  const setFilters = useCallback((patch: Partial<OverviewFilters>) => {
    setFiltersState((current) => ({
      ...current,
      ...patch,
      page: patch.page ?? 1,
    }));
  }, []);

  const resetFilters = useCallback(() => {
    setFiltersState(defaultFilters);
  }, []);

  const refreshData = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
  }, []);

  // After a revision write, a newly opened editor must not seed its draft
  // from the previous revision while the replacement overview is in flight.
  const invalidateOverview = useCallback(() => {
    setOverview(null);
    setDataState("loading");
    refreshData();
  }, [refreshData]);

  const selectWorkspace = useCallback((id: string) => {
    setOverview(null);
    setDataState("loading");
    setFiltersState(defaultFilters);
    setWorkspaceId(id);
    write(WORKSPACE_KEY, id);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await apiSignOut();
    } catch {
      // The local session is cleared even when the server session is already gone.
    }
    setMe(null);
    setSessionState("anonymous");
    setOverview(null);
    setWorkspaceId(null);
    setDataState("idle");
    setDataError(null);
    setFiltersState(defaultFilters);
    try {
      window.localStorage.removeItem(WORKSPACE_KEY);
    } catch {
      // Ignore storage restrictions.
    }
    window.location.hash = "#/login";
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const navigate = useCallback((to: string) => {
    const target = to.startsWith("#") ? to : `#/${to.replace(/^\/+/, "")}`;
    if (window.location.hash === target) return;
    window.location.hash = target;
    window.scrollTo({top: 0, behavior: "auto"});
  }, []);

  const t = useCallback<Translator>((key, values) => translate(locale, key, values), [locale]);
  const tag = locale === "es" ? "es-ES" : "en-US";
  const workspace = useMemo(
    () => workspaces.find((item) => item.id === workspaceId) ?? null,
    [workspaces, workspaceId],
  );
  const role = workspace?.role ?? null;
  const value = useMemo<AppValue>(
    () => ({
      me,
      sessionState,
      meError,
      workspaces,
      workspace,
      workspaceId,
      role,
      canWrite: role === "OWNER" || role === "ADMIN",
      isOwner: role === "OWNER",
      overview,
      dataState,
      dataError,
      filters,
      setFilters,
      resetFilters,
      refreshData,
      invalidateOverview,
      refreshMe,
      selectWorkspace,
      signOut,
      locale,
      setLocale,
      tag,
      theme,
      setTheme,
      t,
      navigate,
    }),
    [
      me,
      sessionState,
      meError,
      workspaces,
      workspace,
      workspaceId,
      role,
      overview,
      dataState,
      dataError,
      filters,
      setFilters,
      resetFilters,
      refreshData,
      invalidateOverview,
      refreshMe,
      selectWorkspace,
      signOut,
      locale,
      setLocale,
      tag,
      theme,
      setTheme,
      t,
      navigate,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp must be used inside AppProvider");
  return value;
}

export function roleLabel(role: Role | string, t: Translator): string {
  switch (role) {
    case "OWNER":
      return t("common.owner");
    case "ADMIN":
      return t("common.admin");
    case "VIEWER":
      return t("common.viewer");
    default:
      return String(role);
  }
}

const STATUS_KEYS: ReadonlySet<MessageKey> = new Set<MessageKey>([
  "status.PASSED",
  "status.FAILED",
  "status.TIMED_OUT",
  "status.INFRA_ERROR",
  "status.CANCELLED",
  "status.QUEUED",
  "status.RUNNING",
  "status.OPEN",
  "status.RESOLVED",
  "status.ACKED",
  "status.VERIFIED",
  "status.PENDING",
  "status.SENT",
  "status.DELIVERED",
  "status.ERROR",
  "status.ACTIVE",
  "status.INACTIVE",
  "status.DISABLED",
  "status.SUCCESS",
  "status.FAILURE",
  "status.UNKNOWN",
]);

export function statusLabel(status: string, t: Translator): string {
  const key = `status.${status}` as MessageKey;
  return STATUS_KEYS.has(key) ? t(key) : status;
}
